// Run with: node --test server/room.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from './room.js';
import { cleanSeatName, cleanSettings, raiseSizes } from '../web/rules.js';

function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CASH = { cash: true, stack: 50, time: 30, ante: true };
const TOUR = { cash: false, stack: 20, time: 30, ante: true };
const token = (i) => `token-of-player-${i}`;

function setUp(settings, n, seed = 1) {
  const room = Room.create({ ...settings, seats: settings.seats ?? n }, seeded(seed));
  for (let i = 0; i < n; i += 1) assert.equal(room.join(token(i), `p${i}`, 0), null);
  return room;
}
const everyone = (n) => new Set(Array.from({ length: n }, (_, i) => token(i)));
const actorToken = (room) => room.actor?.token;
const act = (room, act_, to, now = 0) => room.handle(actorToken(room), { t: 'act', n: room.state.moves, act: act_, to }, now);
const chips = (room) => room.state.players.reduce((a, p) => a + p.stack, 0);

/** Everyone passes, and the next hand comes. */
function nextHand(room, now = 0) {
  room.people.forEach((p) => room.handle(p.token, { t: 'next' }, now));
  assert.ok(room.tick(room.wake));
}

/** Lets the clock run until the hand is over, everyone folding or checking when their time is up. */
function runOut(room, now = 0) {
  for (let i = 0; !room.idle; i += 1) {
    assert.ok(i < 100);
    now = room.wake;
    assert.ok(room.tick(now));
  }
  return now;
}

test('names and settings are checked', () => {
  assert.equal(cleanSeatName(' 준호 '), '준호');
  assert.equal(cleanSeatName('가나다'.normalize('NFD')), '가나다');
  for (const bad of ['', '네글자다', 'a b', '<b>', null]) assert.equal(cleanSeatName(bad), null);
  assert.deepEqual(cleanSettings({ ...CASH, seats: 6, more: 1 }), { ...CASH, seats: 6 });
  for (const bad of [null, {}, CASH, { ...CASH, seats: 9 }, { ...CASH, seats: 6, stack: 30 }, { ...CASH, seats: 6, time: '30' }]) assert.equal(cleanSettings(bad), null);
});

test('raises follow the pot, and those beyond the stack are left out', () => {
  const at = (most) => raiseSizes({ pot: 1400, high: 500, call: 500, least: 1000, most, blind: 200 }).map((x) => x.to);
  assert.deepEqual(at(10200), [1100, 1500, 1800, 2400, 3400]);
  assert.deepEqual(at(1600), [1100, 1500]);
});

test('joining: names are unique, eight fit, the first is the host', () => {
  const room = setUp(CASH, 8);
  assert.equal(room.host.name, 'p0');
  assert.equal(room.join(token(9), 'p9', 0), 'full');
  const small = setUp({ ...CASH, seats: 3 }, 2);
  assert.equal(small.join(token(5), 'p1', 0), 'taken');
  small.presence(new Set([token(0)]), 0);
  assert.equal(small.join(token(5), 'p1', 0), null); // the first p1 had gone
  assert.equal(small.state.players.length, 2);
});

test('nobody sees the cards of others before they are face up', () => {
  const room = setUp(CASH, 4);
  room.handle(token(0), { t: 'start' }, 0);
  for (let i = 0; i < 4; i += 1) {
    const view = room.view(token(i), 0);
    assert.equal(view.hole.length, 2);
    assert.ok(view.players.every((p) => p.cards == null));
    assert.ok(!JSON.stringify(view).includes('token'));
    assert.equal(Boolean(view.turn), room.actor.token === token(i));
  }
  const folder = room.actor;
  act(room, 'fold');
  assert.equal(room.handle(folder.token, { t: 'show', cards: [0] }, 0), 'show'); // not while it is being played
  while (!room.idle) act(room, 'fold');
  assert.ok(room.view(token(0), 0).players.every((p) => p.cards == null));
  assert.equal(room.handle(folder.token, { t: 'show', cards: [1] }, 0), null);
  const seen = room.view(token(folder.id % 4), 0).players.find((p) => p.id === folder.id);
  assert.equal(seen.cards[0], null);
  assert.match(seen.cards[1], /^[2-9TJQKA][cdhs]$/);
  nextHand(room);
  assert.ok(room.view(token(0), 0).players.every((p) => p.cards == null));
});

test('only the player to act can act, once for each decision', () => {
  const room = setUp(CASH, 3);
  assert.equal(room.handle(token(1), { t: 'start' }, 0), 'host');
  room.handle(token(0), { t: 'start' }, 0);
  const { actor } = room;
  const n = room.state.moves;
  const other = room.state.players.find((p) => p !== actor);
  assert.equal(room.handle(other.token, { t: 'act', n, act: 'fold' }, 0), 'late');
  assert.equal(room.handle(actor.token, { t: 'act', n, act: 'check' }, 0), 'act');
  assert.equal(room.handle(actor.token, { t: 'act', n, act: 'raise', to: 1.5 }, 0), 'act');
  assert.equal(room.handle(actor.token, { t: 'act', n, act: 'call' }, 0), null);
  assert.equal(room.handle(actor.token, { t: 'act', n, act: 'call' }, 0), 'late');
});

test('when the time is up a player folds, or checks for free', () => {
  const room = setUp(CASH, 2);
  room.handle(token(0), { t: 'start' }, 0);
  assert.equal(room.tick(30_500), false);
  const { actor } = room;
  assert.equal(room.tick(31_000), true);
  assert.ok(room.idle);
  assert.equal(room.table.seats[room.seatOf(actor)].label, 'fold');
  assert.equal(actor.away, null); // still connected, so still in the next hand
});

test('without a time limit only a lost player is waited for no longer', () => {
  const room = setUp({ ...CASH, time: 0 }, 3);
  room.handle(token(0), { t: 'start' }, 0);
  assert.equal(room.wake, 0);
  const lost = room.actor;
  const others = new Set([...everyone(3)].filter((x) => x !== lost.token));
  room.presence(others, 1000);
  assert.ok(room.wake > 1000);
  room.presence(everyone(3), 2000);
  assert.equal(room.wake, 0);
  room.presence(others, 3000);
  room.tick(room.wake);
  assert.equal(lost.away, 'lost');
  while (!room.idle) act(room, 'fold');
  nextHand(room);
  assert.equal(room.seatOf(lost), -1);
  room.presence(everyone(3), 5000);
  assert.equal(lost.away, null);
});

test('ante off takes only the blinds', () => {
  const pot = (ante) => {
    const room = setUp({ ...CASH, ante }, 3);
    room.handle(token(0), { t: 'start' }, 0);
    return room.table.pot;
  };
  assert.deepEqual([pot(true), pot(false)], [500, 300]);
});

test('ring game: rebuy only without chips, and it counts in the ranking', () => {
  const room = setUp(CASH, 2, 3);
  for (let i = 0; room.state.players.every((p) => p.stack > 0); i += 1) {
    assert.ok(i < 50);
    if (i) nextHand(room);
    else assert.equal(room.handle(token(0), { t: 'start' }, 0), null);
    assert.equal(room.handle(token(0), { t: 'rebuy' }, 0), 'rebuy');
    while (!room.idle) {
      if (room.actor) act(room, room.table.legal().canRaise ? 'raise' : 'call', 1e6);
      else room.tick(room.wake);
    }
  }
  assert.equal(chips(room), 20_000);
  const loser = room.state.players.find((p) => p.stack === 0);
  room.people.forEach((p) => room.handle(p.token, { t: 'next' }, 0));
  assert.equal(room.wake, 0); // one player with chips is not enough
  assert.equal(room.handle(loser.token, { t: 'rebuy' }, 0), null);
  assert.deepEqual(room.ranking().map((x) => x.net), [10_000, -10_000]);
  assert.ok(room.tick(room.wake));
  assert.equal(room.idle, false);
});

test('leaving a ring game folds the hand, keeps the score, and passes the host on', () => {
  const room = setUp(CASH, 3);
  room.handle(token(0), { t: 'start' }, 0);
  room.handle(token(0), { t: 'leave' }, 0);
  assert.equal(room.host.name, 'p1');
  assert.ok(room.table.seats[0].folded);
  runOut(room);
  assert.equal(chips(room), 30_000);
  assert.equal(room.ranking().length, 3);
  assert.equal(room.view(token(1), 0).players.length, 2);
  assert.equal(room.join(token(0), 'p0', 0), null);
  assert.equal(room.state.players.length, 3);
});

test('the next player can start the hand while the host is gone', () => {
  const room = setUp(CASH, 3);
  room.presence(new Set([token(1), token(2)]), 0);
  assert.equal(room.host.name, 'p1');
  room.presence(everyone(3), 0);
  assert.equal(room.host.name, 'p0');
});

test('a phrase every five seconds', () => {
  const room = setUp(CASH, 2);
  assert.deepEqual([room.say(token(0), 2, 10_000), room.say(token(0), 1, 12_000), room.say(token(0), 1, 15_000), room.say(token(1), 99, 0)], [2, -1, 1, -1]);
});

test('the next hand comes when everyone has shown or passed', () => {
  const room = setUp(CASH, 3);
  room.handle(token(0), { t: 'start' }, 0);
  runOut(room);
  assert.equal(room.handle(token(0), { t: 'start' }, 0), 'running');
  room.handle(token(0), { t: 'next' }, 100_000);
  room.handle(token(1), { t: 'next' }, 100_000);
  assert.deepEqual(room.view(token(0), 0).waiting, ['p2']);
  assert.equal(room.wake, 0);
  room.handle(token(2), { t: 'show', cards: [0] }, 100_000);
  assert.equal(room.wake, 103_000); // time to see the card
  room.tick(room.wake);
  assert.equal(room.state.hands, 2);
  runOut(room);
  // Nobody waits for one who is gone or rests.
  room.handle(token(0), { t: 'next' }, 200_000);
  room.handle(token(1), { t: 'rest', on: true }, 200_000);
  assert.equal(room.wake, 0);
  room.presence(new Set([token(0), token(1)]), 200_000);
  assert.equal(room.wake, 0); // but one player is not enough
  room.presence(everyone(3), 200_000);
  assert.deepEqual(room.view(token(0), 0).waiting, ['p2']);
});

test('computers fill the empty seats, and give them up in a ring game', () => {
  const room = setUp({ ...CASH, seats: 4 }, 1);
  assert.equal(room.view(token(0), 0).bots, 3);
  assert.equal(room.handle(token(0), { t: 'start' }, 0), null);
  assert.equal(room.present.length, 4);
  assert.ok(!/style|token|bot:/.test(JSON.stringify(room.view(token(0), 0))));
  assert.equal(room.join(token(1), 'p1', 0), null);
  runOut(room);
  nextHand(room);
  assert.deepEqual([room.people.length, room.present.length, room.state.seats.length], [2, 4, 4]);
  runOut(room);
  room.handle(token(1), { t: 'leave' }, 0);
  nextHand(room);
  assert.equal(room.present.length, 4);
  assert.equal(room.state.players.filter((p) => p.bot).length, 3); // the one that got up came back
  // A room kept from before there were computers.
  const old = setUp(CASH, 2);
  delete old.state.settings.seats;
  assert.equal(old.view(token(0), 0).bots, 0);
  assert.equal(old.join(token(2), 'p2', 0), null);
});

test('a tournament against computers ends when the last person is out', () => {
  const room = setUp({ ...TOUR, seats: 6 }, 2);
  room.presence(new Set([token(0)]), 0); // one has gone, and a computer takes that seat too
  assert.equal(room.view(token(0), 0).bots, 5);
  room.handle(token(0), { t: 'start' }, 0);
  assert.equal(room.state.seats.length, 6);
  assert.equal(chips(room), 6 * 4000);
  for (let i = 0; room.state.phase === 'play'; i += 1) {
    assert.ok(i < 5000);
    if (room.idle) nextHand(room);
    else if (room.actor?.token === token(0)) act(room, room.table.legal().canRaise ? 'raise' : 'call', 1e6);
    else room.tick(room.wake);
  }
  const places = room.ranking().map((p) => p.place);
  assert.equal(places[0], 1);
  assert.ok(places.every((p) => p >= 1 && p <= 6));
  assert.equal(chips(room), 6 * 4000);
  room.handle(token(0), { t: 'again' }, 0);
  assert.equal(room.state.players.length, 1);
});

test('a player without chips does not make the computers play on', () => {
  const room = setUp({ ...CASH, seats: 4 }, 1);
  room.handle(token(0), { t: 'start' }, 0);
  runOut(room);
  room.find(token(0)).stack = 0;
  room.handle(token(0), { t: 'next' }, 0);
  assert.equal(room.wake, 0);
  room.handle(token(0), { t: 'rebuy' }, 0);
  assert.ok(room.wake);
});

test('whole games by random players, kept and read back after every step', () => {
  for (let seed = 1; seed <= 150; seed += 1) {
    const random = seeded(seed);
    const n = 2 + (seed % 7);
    const cash = seed % 3 === 0;
    let room = setUp({ ...(cash ? CASH : TOUR), ante: seed % 2 === 0, seats: Math.min(8, n + (seed % 4)) }, n, seed);
    let now = 0;
    
    for (let step = 0; room.state.phase !== 'done' && step < 3000; step += 1) {
      room = new Room(JSON.parse(JSON.stringify(room.save())), random);
      if (random() < 0.01) room.presence(new Set([...everyone(n)].filter(() => random() < 0.8)), now);
      if (random() < 0.02) room.presence(everyone(n), now);
      if (random() < 0.002) room.handle(token(Math.floor(random() * n)), { t: 'leave' }, now);
      for (let i = 0; i < n; i += 1) room.view(token(i), now);
      if (room.idle) {
        if (cash && room.state.hands > 60) break;
        if (random() < 0.2) room.presence(everyone(n), now);
        if (room.state.phase === 'lobby') room.handle(room.host?.token, { t: 'start' }, now);
        for (const p of room.people) if (room.handle(p.token, { t: 'rebuy' }, now)) room.handle(p.token, { t: 'next' }, now);
        if (room.wake) now = Math.max(now, room.wake);
        room.tick(now);
        if (cash && !room.people.length) break;
      } else if (room.actor && !room.actor.bot && random() < 0.95) {
        const { call, canRaise, least, most } = room.table.legal();
        const x = random();
        const [move, to] = canRaise && x < 0.25 ? ['raise', x < 0.05 ? most : least] : call ? [x < 0.6 ? 'call' : 'fold'] : ['check'];
        assert.equal(act(room, move, to, now), null);
      } else {
        now = Math.max(now, room.wake);
        assert.ok(room.tick(now), `seed ${seed} is stuck`);
      }
      if (room.idle && cash) assert.equal(chips(room), room.state.players.reduce((a, p) => a + p.buys, 0) * 10_000);
      assert.ok(room.view(token(0), now).players.length <= 8);
    }
    if (!cash) {
      assert.equal(room.state.phase, 'done', `seed ${seed}`);
      const total = room.state.players.length;
      const places = room.state.players.map((p) => p.place).sort((a, b) => a - b);
      assert.equal(places[0], 1);
      assert.ok(places.every((p) => p >= 1 && p <= total));
    }
  }
});
