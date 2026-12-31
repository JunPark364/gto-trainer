// One home game: who sits where, the hand being played, and what each player may see.
// It knows nothing of sockets or storage. `state` is a plain object, kept between calls.

import { cardName } from '../web/deck.js';
import { Table } from '../web/table.js';
import { level } from '../web/tournament.js';
import { decide, drawStyle } from '../web/bots.js';
import { BLIND_HANDS, CHAT_MS, CHIPS, cleanSeatName, cleanSettings, MAX_PLAYERS, PHRASES } from '../web/rules.js';

const STREET_MS = 800; // to see the last action before the next card
const ALLIN_MS = 1500; // between cards when everyone is all in
const GRACE_MS = 1000; // for a tap that was on its way when the time ran out
const LOST_MS = 30_000; // to come back, for a player who lost the connection
const AWAY_MS = 1000;
const THINK_MS = 900; // a computer takes this long, up to twice as long
const ALONE_MS = 500; // and this long once no person is in the hand
const NEXT_MS = 700; // to the next hand, once everyone is done with the last one
const SHOW_MS = 3000; // but long enough to see cards that were shown last

export class Room {
  /** `random` deals the cards. `chance` is for the computers, who need a lot of it and quickly. */
  constructor(state, random, chance = random) {
    this.state = state;
    this.random = random;
    this.chance = chance;
    this.table = state.table ? Table.from(state.table) : null;
  }

  static create(settings, random, chance) {
    return new Room({ settings, phase: 'lobby', players: [], nextId: 1, host: 0, hands: 0, moves: 0 }, random, chance);
  }

  /** What to keep. */
  save() {
    if (!this.table) return { ...this.state, table: null };
    const { random, ...table } = this.table;
    return { ...this.state, table };
  }

  find(token) {
    return this.state.players.find((p) => p.token === token);
  }

  get present() {
    return this.state.players.filter((p) => !p.left);
  }

  /** Those of them who are not computers. */
  get people() {
    return this.present.filter((p) => !p.bot);
  }

  /** How many computers the next hand needs to fill the seats. */
  get wanted() {
    const { settings, phase } = this.state;
    if (!settings.cash && phase !== 'lobby') return this.present.filter((p) => p.bot).length;
    // A tournament starts without those who are not connected; a ring game keeps their seats.
    const taken = settings.cash ? this.people : this.people.filter((p) => p.online && !p.away);
    return Math.max(0, (settings.seats ?? 0) - taken.length);
  }

  /** Whoever made the room. While that player is not there, the next one can go on in their place. */
  get host() {
    const { host } = this.state;
    const here = this.people.filter((p) => p.online);
    return here.find((p) => p.id === host) ?? here[0] ?? this.people.find((p) => p.id === host);
  }

  /** Between hands, or before the first. */
  get idle() {
    return !this.table || Boolean(this.table.result);
  }

  get blind() {
    const { settings, hands, started } = this.state;
    if (settings.cash) return CHIPS;
    return CHIPS * level({ rising: true, stack: settings.stack, seats: { length: started ?? this.present.length } }, Math.max(0, hands - 1), BLIND_HANDS);
  }

  get startStack() {
    return this.state.settings.stack * CHIPS;
  }

  /** Sits a player down. Returns an error, or null. */
  join(token, text, now) {
    const { state } = this;
    const known = this.find(token);
    if (known && !known.left) return null;
    const name = cleanSeatName(text);
    if (!name) return 'name';
    const cash = state.settings.cash;
    if (!cash && state.phase !== 'lobby') return 'started';
    // In the lobby a seat whose player is gone is free again.
    const same = state.players.find((p) => p !== known && p.name === name);
    if (same && !(state.phase === 'lobby' && !same.online)) return 'taken';
    if (same) state.players = state.players.filter((p) => p !== same);
    if (this.people.length >= (state.settings.seats ?? MAX_PLAYERS)) return 'full';
    if (known) {
      // Back in a ring game: with the chips and the score from before.
      Object.assign(known, { name, left: false, online: true, away: null, done: true });
      this.seatBots();
      this.advance(now);
      return null;
    }
    const player = { id: state.nextId, token, name, stack: this.startStack, buys: 1, online: true, away: null, left: false, place: 0, shown: [], said: 0, done: true };
    state.nextId += 1;
    state.players.push(player);
    if (!this.people.some((p) => p.id === state.host)) state.host = player.id;
    this.seatBots();
    this.advance(now);
    return null;
  }

  /** Between hands of a ring game, or as a game starts: computers take the empty seats and give them up to people. */
  seatBots(wanted = this.wanted) {
    const { state } = this;
    if (!this.idle || state.phase !== 'play') return;
    const seated = this.present.filter((p) => p.bot).sort((a, b) => b.stack - a.stack);
    seated.slice(wanted).forEach((p) => { p.left = true; });
    const gone = state.players.filter((p) => p.bot && p.left);
    for (let n = seated.length; n < wanted; n += 1) {
      // One that was here before comes back with its chips and its score.
      const back = gone.pop();
      if (back) back.left = false;
      else this.addBot();
    }
  }

  addBot() {
    const { state } = this;
    let k = 1;
    while (state.players.some((p) => p.name === `봇${k}`)) k += 1;
    const id = state.nextId;
    state.nextId += 1;
    // No player can have a token with a colon.
    const bot = { id, token: `bot:${id}`, bot: true, style: drawStyle(this.chance), name: `봇${k}`, stack: this.startStack, buys: 1, online: true, away: null, left: false, place: 0, shown: [], said: 0 };
    state.players.splice(Math.floor(this.chance() * (state.players.length + 1)), 0, bot);
  }

  /** Who is connected now. */
  presence(tokens, now) {
    let changed = false;
    for (const p of this.state.players) {
      if (p.bot) continue;
      const online = tokens.has(p.token);
      if (online && p.away === 'lost') p.away = null;
      if (p.online === online) continue;
      p.online = online;
      changed = true;
      if (this.actor === p && !this.state.settings.time) this.state.deadline = online ? 0 : now + LOST_MS;
    }
    if (changed) this.advance(now);
    return changed;
  }

  seatOf(player) {
    return this.table ? this.state.seats.indexOf(player.id) : -1;
  }

  get actor() {
    if (this.idle || this.table.turn < 0) return null;
    const id = this.state.seats[this.table.turn];
    return this.state.players.find((p) => p.id === id);
  }

  /** Does what a player asks. Returns an error, or null. */
  handle(token, msg, now) {
    const error = this.obey(token, msg, now);
    if (!error) this.advance(now);
    return error;
  }

  obey(token, msg, now) {
    const { state } = this;
    const me = this.find(token);
    if (!me || me.left) return 'unknown';
    const isHost = this.host === me;
    switch (msg.t) {
      case 'start': return !isHost ? 'host' : state.phase === 'lobby' ? this.start(now) : 'running';
      case 'settings': {
        const settings = cleanSettings(msg.settings);
        if (!isHost || state.phase !== 'lobby' || !settings) return 'settings';
        state.settings = { ...settings, seats: Math.max(settings.seats, this.people.length) };
        state.players.forEach((p) => { p.stack = this.startStack; });
        return null;
      }
      case 'again': {
        if (!isHost || !this.idle || state.phase === 'lobby') return 'again';
        state.players = this.people.filter((p) => p.online);
        state.players.forEach((p) => Object.assign(p, { stack: this.startStack, buys: 1, place: 0, away: null, shown: [] }));
        this.table = null;
        Object.assign(state, { phase: 'lobby', hands: 0, seats: [], button: null, started: undefined, host: me.id });
        return null;
      }
      case 'act': {
        // `n` says which decision was on screen, so that a late tap never answers the next one.
        if (this.actor !== me || msg.n !== state.moves) return 'late';
        const { call } = this.table.legal();
        if (!['fold', 'check', 'call', 'raise'].includes(msg.act) || (msg.act === 'check' && call) || (msg.act === 'call' && !call)) return 'act';
        if (msg.act === 'raise' && !Number.isSafeInteger(msg.to)) return 'act';
        this.move(msg.act, msg.to, now);
        return null;
      }
      case 'show': {
        // Anyone who was dealt in may show cards once the hand is over, until the next one.
        if (!this.table?.result || this.seatOf(me) < 0 || !Array.isArray(msg.cards)) return 'show';
        me.shown = [0, 1].filter((i) => me.shown.includes(i) || msg.cards.includes(i));
        me.done = true;
        state.shownAt = now;
        return null;
      }
      case 'next':
        if (!this.idle || state.phase !== 'play') return 'next';
        me.done = true;
        return null;
      case 'rest':
        me.away = msg.on ? 'rest' : null;
        me.done = true;
        return null;
      case 'rebuy':
        if (!state.settings.cash || state.phase !== 'play' || me.stack > 0 || (!this.idle && this.seatOf(me) >= 0)) return 'rebuy';
        me.stack = this.startStack;
        me.buys += 1;
        me.away = null;
        me.done = true;
        return null;
      case 'leave':
        this.leave(me, now);
        return null;
      default: return 'unknown';
    }
  }

  /** The number of a phrase that may be said now, or -1. */
  say(token, i, now) {
    const me = this.find(token);
    if (!me || me.left || !Number.isInteger(i) || !PHRASES[i] || now - me.said < CHAT_MS - 200) return -1;
    me.said = now;
    return i;
  }

  leave(me, now) {
    const { state } = this;
    const running = !this.idle && this.seatOf(me) >= 0;
    if (state.phase === 'lobby') state.players = state.players.filter((p) => p !== me);
    me.left = true;
    if (state.host === me.id) state.host = this.people.find((p) => p.online)?.id ?? this.people[0]?.id ?? 0;
    if (running) {
      const before = this.table.turn;
      this.table.quit(this.seatOf(me));
      if (this.table.turn !== before) this.moved(now);
    } else if (!state.settings.cash && state.phase === 'play' && !me.place) {
      me.place = this.alive.length;
      me.stack = 0;
      this.checkDone();
    }
  }

  /** Who is still in the tournament. */
  get alive() {
    return this.state.players.filter((p) => !p.place);
  }

  checkDone() {
    const { state } = this;
    const { alive } = this;
    if (state.settings.cash || !this.idle || (alive.length > 1 && alive.some((p) => !p.bot))) return;
    // Computers that are left among themselves do not play on: their chips decide.
    const places = alive.map((p) => 1 + alive.filter((x) => x.stack > p.stack).length);
    alive.forEach((p, i) => { p.place = places[i]; });
    state.phase = 'done';
  }

  /** Whether a player is dealt into the next hand. One who is absent is left out of a ring game, but pays blinds in a tournament that has begun. */
  ready(p) {
    const { settings, phase } = this.state;
    return !p.left && p.stack > 0 && ((phase !== 'lobby' && !settings.cash) || (p.online && !p.away));
  }

  /** Whether the next hand can be dealt. Computers alone do not play. */
  get enough() {
    const people = this.people.filter((p) => this.ready(p)).length;
    return people > 0 && people + this.wanted > 1;
  }

  /** Those who have not yet shown their cards or passed. Nobody waits for players who are away. */
  get waiting() {
    if (!this.idle || this.state.phase !== 'play') return [];
    return this.people.filter((p) => p.online && !p.away && !p.place && !p.done);
  }

  /** Lets the next hand come when everyone is done with the last one. */
  advance(now) {
    const { state } = this;
    if (!this.idle || state.phase !== 'play') return;
    const go = this.enough && !this.waiting.length && this.people.some((p) => p.online && !p.away);
    state.nextAt = go ? Math.max(state.nextAt || now + NEXT_MS, (state.shownAt ?? 0) + SHOW_MS) : 0;
  }

  start(now) {
    const { state } = this;
    const { cash } = state.settings;
    if (!this.idle || state.phase === 'done') return 'running';
    const first = state.phase === 'lobby';
    if (!this.enough) return 'alone';
    const { wanted } = this; // counted before the game is under way
    if (first) {
      if (!cash) state.players = state.players.filter((p) => this.ready(p));
      state.phase = 'play';
    }
    if (first || cash) this.seatBots(wanted);
    if (cash) state.players.filter((p) => p.bot && !p.left && !p.stack).forEach((p) => { p.stack = this.startStack; p.buys += 1; });
    const dealt = state.players.filter((p) => this.ready(p));
    if (first) {
      state.started = dealt.length;
    }
    // The button goes to the next player who is dealt in.
    const order = state.players.map((p) => p.id);
    const from = order.indexOf(state.button);
    const turn = from < 0 ? Math.floor(this.random() * order.length) : from;
    for (let k = 1; k <= order.length; k += 1) {
      const id = order[(turn + k) % order.length];
      if (dealt.some((p) => p.id === id)) { state.button = id; break; }
    }
    state.hands += 1;
    state.players.forEach((p) => { p.shown = []; p.done = !dealt.includes(p); });
    state.shownAt = 0;
    state.seats = dealt.map((p) => p.id);
    const { blind } = this;
    this.table = new Table(dealt.map((p) => ({ stack: p.stack, style: p.style })), state.seats.indexOf(state.button), this.random, blind, state.settings.ante ? blind : 0);
    this.table.deal();
    this.moved(now);
    return null;
  }

  move(act, to, now) {
    this.table.act(act, to);
    this.moved(now);
  }

  /** After every change of turn: sets the clock, or lets the next card come. */
  moved(now) {
    const { state, table } = this;
    state.moves += 1;
    state.deadline = 0;
    state.dealAt = 0;
    state.nextAt = 0;
    if (table.turn < 0) {
      if (table.live.length === 1) this.proceed(now);
      else state.dealAt = now + (table.open ? ALLIN_MS : STREET_MS);
      return;
    }
    const { time } = state.settings;
    const { actor } = this;
    state.turnAt = now;
    if (actor.bot) state.deadline = now + (this.watched ? Math.round(THINK_MS * (1 + this.chance())) : ALONE_MS);
    else if (actor.away) state.deadline = now + AWAY_MS;
    else if (time) state.deadline = now + time * 1000;
    else if (!actor.online) state.deadline = now + LOST_MS;
  }

  /** Whether a person still has cards. */
  get watched() {
    return this.table.live.some((x) => !x.style);
  }

  proceed(now) {
    this.table.proceed();
    if (!this.table.result) return this.moved(now);
    const { state, table } = this;
    state.dealAt = 0;
    state.deadline = 0;
    const seated = state.seats.map((id, i) => ({ p: state.players.find((x) => x.id === id), seat: table.seats[i] }));
    seated.forEach(({ p, seat }) => { p.stack = seat.stack; });
    if (state.settings.cash) return this.advance(now);
    // Of those who go out in the same hand, whoever had more before it places higher.
    const out = seated.filter(({ p }) => !p.place && (p.stack === 0 || p.left));
    const left = this.alive.length - out.length;
    out.forEach((x) => { x.place = left + 1 + out.filter((y) => y.seat.before > x.seat.before).length; });
    out.forEach(({ p, place }) => { p.place = place; p.stack = 0; });
    this.checkDone();
    return this.advance(now);
  }

  /** When `tick` has something to do next, or 0. */
  get wake() {
    const { deadline, dealAt, nextAt } = this.state;
    if (this.idle) return nextAt || 0;
    return dealAt || (deadline ? deadline + (this.actor?.away || this.actor?.bot ? 0 : GRACE_MS) : 0);
  }

  /** Does what is due. Returns whether anything changed. */
  tick(now) {
    if (!this.wake || now < this.wake) return false;
    if (this.idle) {
      this.state.nextAt = 0;
      this.start(now);
      return true;
    }
    if (this.state.dealAt) {
      this.proceed(now);
      return true;
    }
    const { actor } = this;
    if (actor.bot) {
      const { act, to } = decide(this.table, this.chance);
      this.move(act, to, now);
      return true;
    }
    if (!actor.online && !actor.away) actor.away = 'lost';
    this.move(this.table.legal().call ? 'fold' : 'check', 0, now);
    return true;
  }

  /** What one player may see. Nobody else's cards are in it unless they are face up. */
  view(token, now) {
    const { state, table } = this;
    const me = this.find(token);
    const over = Boolean(table?.result);
    const { settings } = state;
    const shown = state.players.filter((p) => !p.left || (!this.idle && this.seatOf(p) >= 0));
    // People who came during the hand wait for a computer to get up. The table has room for eight.
    const spare = (p) => (p === me ? 0 : this.seatOf(p) < 0 ? 1 : p.bot && table.seats[this.seatOf(p)].folded ? 2 : 0);
    const hidden = new Set(shown.filter(spare).sort((a, b) => spare(b) - spare(a)).slice(0, Math.max(0, shown.length - MAX_PLAYERS)));
    const players = shown.filter((p) => !hidden.has(p)).map((p) => {
      const i = this.seatOf(p);
      const base = { id: p.id, name: p.name, bot: p.bot, stack: p.stack, online: p.online, resting: p.away === 'rest', place: p.place };
      if (i < 0) return base;
      const t = table.seats[i];
      const faceUp = !t.folded && (table.open || table.result?.showdown);
      const cards = t.hole.map((c, k) => (faceUp || (over && p.shown.includes(k)) ? cardName(c) : null));
      return {
        ...base,
        stack: over ? p.stack : t.stack,
        dealt: true,
        pos: table.position(i),
        button: i === table.button,
        bet: t.bet,
        label: t.label,
        folded: t.folded,
        turn: i === table.turn,
        won: over && table.result.winners.includes(i),
        net: over ? table.result.net[i] : 0,
        cards: cards.some(Boolean) ? cards : null,
      };
    });
    const seat = me ? this.seatOf(me) : -1;
    const next = settings.cash ? null : this.nextBlind();
    return {
      settings,
      phase: state.phase,
      me: me?.id,
      host: this.host?.id,
      hands: state.hands,
      blind: table && !over ? table.blind : this.blind,
      next,
      players,
      bots: state.phase === 'lobby' ? this.wanted : 0,
      table: table && { street: table.street, board: table.board.map(cardName), pot: table.pot, over, showdown: Boolean(table.result?.showdown) },
      hole: seat >= 0 ? table.seats[seat].hole.map(cardName) : null,
      shown: me?.shown ?? [],
      done: Boolean(me?.done),
      waiting: this.waiting.map((p) => p.name),
      enough: this.enough,
      turn: this.actor === me && me ? { n: state.moves, ...table.legal(), pot: table.pot, high: table.high, blind: table.blind, limp: table.street === 0 && table.raises === 0 } : null,
      clock: this.actor && settings.time ? { left: Math.max(0, state.deadline - now), all: settings.time * 1000 } : null,
      ranking: state.phase === 'lobby' ? [] : this.ranking(),
    };
  }

  /** When and to what the blinds rise, or null when they stay. */
  nextBlind() {
    const { hands, settings, started } = this.state;
    const played = Math.max(0, hands - 1);
    const to = CHIPS * level({ rising: true, stack: settings.stack, seats: { length: started ?? this.present.length } }, played + BLIND_HANDS, BLIND_HANDS);
    return to > this.blind ? { hands: BLIND_HANDS - (played % BLIND_HANDS), blind: to } : null;
  }

  /** Ring game: chips won or lost, less every buy-in. Tournament: places, and by chips who is still in. */
  ranking() {
    const { settings, players } = this.state;
    const rows = players.map((p) => ({ id: p.id, name: p.name, stack: p.stack, buys: p.buys, place: p.place, left: p.left, net: p.stack - p.buys * this.startStack }));
    if (settings.cash) return rows.sort((a, b) => b.net - a.net);
    return rows.sort((a, b) => (a.place || 0) - (b.place || 0) || b.stack - a.stack);
  }
}
