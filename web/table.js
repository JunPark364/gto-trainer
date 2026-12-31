// A full no-limit table for free play: any number of players to the river, all-ins and side pots.
// Chips are whole numbers.

import { shuffle, worth } from './deck.js';

/** The big blind, unless a table is given another. */
export const BB = 10;

const POSITIONS = ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];

export class Table {
  /** `seats` is a list of { stack, style }. In free play seat 0 is the player's. */
  constructor(seats, button, random = Math.random, blind = BB, ante = blind) {
    this.seats = seats.map((s) => ({ ...s }));
    this.button = button;
    this.random = random;
    this.blind = blind;
    this.ante = ante;
  }

  /** A table as it was kept with JSON.stringify. */
  static from(data) {
    return Object.assign(Object.create(Table.prototype), data);
  }

  get size() {
    return this.seats.length;
  }

  /** Two players: the button posts the small blind and acts first before the flop, last after it. */
  get bigBlind() {
    return (this.button + (this.size === 2 ? 1 : 2)) % this.size;
  }

  /** How many are still to act behind a seat before the flop: 0 for the big blind, 1 for the small. */
  behind(i) {
    return (this.bigBlind - i + this.size) % this.size;
  }

  /** What each seat is called in this hand. */
  position(i) {
    return POSITIONS[7 - this.behind(i)];
  }

  deal() {
    const n = this.size;
    const cards = shuffle(2 * n + 5, this.random);
    this.runout = cards.slice(2 * n);
    this.seats.forEach((s, i) => {
      Object.assign(s, { hole: [cards[2 * i], cards[2 * i + 1]], before: s.stack, bet: 0, paid: 0, folded: false, acted: false, label: '', history: [] });
    });
    this.board = [];
    this.street = 0;
    this.raises = 0; // on this street
    this.raiser = -1; // the last one to bet or raise, on any street
    this.preflopRaiser = -1;
    this.dead = 0;
    this.result = null;
    const bb = this.bigBlind;
    const sb = (bb - 1 + n) % n;
    this.pay(sb, this.blind / 2);
    this.pay(bb, this.blind);
    // The big blind pays the ante for everyone.
    const ante = Math.min(this.ante, this.seats[bb].stack);
    this.seats[bb].stack -= ante;
    this.dead = ante;
    this.high = this.blind;
    this.step = this.blind; // the smallest full raise
    this.turn = this.next(bb);
    if (this.settled()) this.turn = -1;
  }

  pay(i, chips) {
    const s = this.seats[i];
    const x = Math.min(chips, s.stack);
    s.stack -= x;
    s.bet += x;
    s.paid += x;
  }

  get pot() {
    return this.dead + this.seats.reduce((a, s) => a + s.paid, 0);
  }

  get live() {
    return this.seats.filter((s) => !s.folded);
  }

  /** Whether this seat still has a decision on this street. */
  owes(i) {
    const s = this.seats[i];
    return !s.folded && s.stack > 0 && (!s.acted || s.bet < this.high);
  }

  /** Nobody is left to act: one player remains, or everyone has answered the last bet. */
  settled() {
    if (this.live.length === 1) return true;
    const owing = this.seats.map((_, i) => i).filter((i) => this.owes(i));
    if (!owing.length) return true;
    // A single player with chips has nobody to bet against once the bet is matched.
    const one = this.seats[owing[0]];
    return this.live.every((s) => s === one || (s.stack === 0 && s.bet <= one.bet));
  }

  /** The next seat after `i` that has a decision, or -1. */
  next(i) {
    for (let k = 1; k <= this.size; k += 1) {
      const j = (i + k) % this.size;
      if (this.owes(j)) return j;
    }
    return -1;
  }

  /** What the seat whose turn it is may do. Raises are totals for this street. */
  legal() {
    const s = this.seats[this.turn];
    const call = Math.min(this.high - s.bet, s.stack);
    const most = s.bet + s.stack;
    // After an all-in below a full raise, those who have acted may only call or fold.
    const rivals = this.seats.some((x) => x !== s && !x.folded && x.stack > 0);
    const canRaise = most > this.high && !s.acted && rivals;
    return { call, canRaise, least: Math.min(this.high + this.step, most), most };
  }

  /** `act` is fold, check, call or raise (also for a bet), `to` the total for a raise. */
  act(act, to = 0) {
    const i = this.turn;
    const s = this.seats[i];
    const { call, canRaise, least, most } = this.legal();
    if (act === 'fold' && call === 0) act = 'check';
    if (act === 'check' && call > 0) throw new Error('there is a bet to answer');
    if (act === 'raise' && !canRaise) act = call ? 'call' : 'check';
    const potBefore = this.pot;
    let kind = act;
    if (act === 'fold') s.folded = true;
    if (act === 'call') {
      kind = this.street === 0 && this.raises === 0 ? 'limp' : 'call';
      this.pay(i, call);
    }
    if (act === 'raise') {
      const total = Math.round(Math.min(most, Math.max(least, to)));
      const by = total - this.high;
      kind = total === most ? 'allin' : this.high === 0 ? 'bet' : 'raise';
      this.pay(i, total - s.bet);
      if (by >= this.step) {
        this.step = by;
        this.seats.forEach((x) => { x.acted = false; });
      }
      this.high = total;
      this.raises += 1;
      this.raiser = i;
      if (this.street === 0) this.preflopRaiser = i;
    }
    s.acted = true;
    s.label = kind;
    s.history.push({ street: this.street, kind, raises: this.raises, part: act === 'raise' ? s.bet / potBefore : 0 });
    this.turn = this.settled() ? -1 : this.next(i);
  }

  /** Folds a seat that gets up, also out of turn. Someone who is all in stays in the hand. */
  quit(i) {
    const s = this.seats[i];
    if (this.result || s.folded || s.stack === 0) return;
    s.folded = true;
    s.label = 'fold';
    if (this.turn < 0) return;
    if (this.settled()) this.turn = -1;
    else if (this.turn === i) this.turn = this.next(i);
  }

  /** Deals the next street, or ends the hand. Call it when `turn` is -1. */
  proceed() {
    if (this.live.length === 1 || this.street === 3) return this.finish();
    this.street += 1;
    this.board = this.runout.slice(0, this.street + 2);
    this.raises = 0;
    this.high = 0;
    this.step = this.blind;
    this.seats.forEach((s) => {
      s.bet = 0;
      s.acted = false;
      if (!s.folded && s.stack > 0) s.label = '';
    });
    this.turn = this.live.filter((s) => s.stack > 0).length > 1 ? this.next(this.button) : -1;
    return undefined;
  }

  /** Everyone left is all in, or all but one: the cards are turned over while the board comes. */
  get open() {
    return !this.result && this.live.length > 1 && this.turn < 0 && this.live.filter((s) => s.stack > 0).length < 2;
  }

  finish() {
    const n = this.size;
    const contenders = this.seats.map((s, i) => i).filter((i) => !this.seats[i].folded);
    const showdown = contenders.length > 1;
    const score = new Map(contenders.map((i) => [i, showdown ? worth([...this.seats[i].hole, ...this.board]) : 1]));
    const won = Array(n).fill(0);
    const winners = new Set();
    // One pot for every size of contribution, from the smallest up.
    let from = 0;
    let extra = this.dead;
    for (const level of [...new Set(contenders.map((i) => this.seats[i].paid))].sort((a, b) => a - b)) {
      const pot = extra + this.seats.reduce((a, s) => a + Math.max(0, Math.min(s.paid, level) - from), 0);
      extra = 0;
      const inIt = contenders.filter((i) => this.seats[i].paid >= level);
      const best = Math.max(...inIt.map((i) => score.get(i)));
      // Odd chips go to the first winners after the button.
      const share = inIt.filter((i) => score.get(i) === best).sort((a, b) => ((a - this.button - 1 + n) % n) - ((b - this.button - 1 + n) % n));
      share.forEach((i, k) => { won[i] += Math.floor(pot / share.length) + (k < pot % share.length ? 1 : 0); });
      // Getting back what nobody called is not winning.
      if (inIt.length > 1 || contenders.length === 1) share.forEach((i) => winners.add(i));
      from = level;
    }
    // A folded player can have paid more than anyone left, when the bet was never called.
    const rest = this.seats.reduce((a, s) => a + Math.max(0, s.paid - from), 0);
    if (rest) won[[...winners][0]] += rest;
    this.seats.forEach((s, i) => { s.stack += won[i]; });
    this.result = { showdown, winners: [...winners], won, net: this.seats.map((s) => s.stack - s.before) };
  }
}
