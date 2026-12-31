// Run with: node --test web/free.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardName, HANDS, place, worth } from './deck.js';
import { BB, blindLevel, Table } from './table.js';
import { decide, equity, favour, STYLES } from './bots.js';

const card = (name) => '23456789TJQKA'.indexOf(name[0]) * 4 + 'cdhs'.indexOf(name[1]);
const hand = (text) => text.split(' ').map(card);

/** The same numbers every time, so that a failure can be looked at. */
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const total = (table) => table.seats.reduce((a, s) => a + s.stack, 0);

/** Plays a hand to its end. `each` sees every decision before it is made. */
function playOut(table, random, each = () => {}) {
  table.deal();
  const start = table.seats.reduce((a, s) => a + s.before, 0);
  for (let guard = 0; !table.result; guard += 1) {
    assert.ok(guard < 300, 'the hand never ends');
    if (table.turn < 0) { table.proceed(); continue; }
    assert.equal(total(table) + table.pot, start);
    const move = decide(table, random);
    each(table, move);
    table.act(move.act, move.to);
  }
  assert.equal(total(table), start, 'chips are neither made nor lost');
  assert.ok(table.seats.every((s) => s.stack >= 0));
}

test('hands rank in the right order', () => {
  const order = ['2c 7d 9h Js Kc 3d 4h', '2c 2d 9h Js Kc 3d 4h', '2c 2d 9h 9s Kc 3d 4h', '2c 2d 2h 9s Kc 3d 4h', 'Ac 2d 3h 4s 5c 9d Kh', '2c 3d 4h 5s 6c 9d Kh',
    '2c 4c 9c Jc Kc 3d 4h', '2c 2d 2h 9s 9c 3d 4h', '2c 2d 2h 2s 9c 3d 4h', 'Ac 2c 3c 4c 5c 9d Kh', 'Tc Jc Qc Kc Ac 9d Kh'].map((x) => worth(hand(x)));
  order.forEach((x, i) => assert.ok(i === 0 || x > order[i - 1], `place ${i}`));
  assert.equal(worth(hand('Ac Kd Qh Js 9c 2d 3h')), worth(hand('Ad Kh Qs Jc 9d 4s 5s')));
  assert.ok(worth(hand('Ac Ad Kh Ks 9c 9d 2h')) > worth(hand('Ac Ad Qh Qs Jc Jd Th')));
  assert.equal(cardName(card('Ts')), 'Ts');
});

test('good starting hands come first', () => {
  assert.equal(HANDS.length, 1326);
  const at = (x) => place(hand(x));
  assert.ok(at('Ac Ad') < 0.005 && at('7c 2d') > 0.9);
  assert.ok(at('Ac Kc') < at('Ac Kd') && at('Ac Kd') < at('Kc Jd') && at('8c 7c') < at('8c 7d'));
});

function rigged(stacks, holes, board, button = 0) {
  const table = new Table(stacks.map((stack) => ({ stack, style: 'balanced' })), button, seeded(1));
  table.deal();
  table.seats.forEach((s, i) => { s.hole = hand(holes[i]); });
  table.runout = hand(board);
  return table;
}

test('side pots go to the best hand that paid for them', () => {
  // Button 100, small blind 300, big blind 500 chips. All go all in.
  const table = rigged([100, 300, 500], ['Ac Ad', 'Kc Kd', 'Qc Qd'], '2h 3s 7d 8h 9s');
  table.act('raise', 100);
  table.act('raise', 300);
  table.act('call');
  assert.equal(table.turn, -1);
  assert.ok(table.open);
  while (!table.result) table.proceed();
  // The ante and 100 from each go to the aces, 200 more from two to the kings.
  assert.deepEqual(table.seats.map((s) => s.stack), [310, 400, 190]);
  assert.deepEqual(table.result.winners, [0, 1]);
});

test('a split pot is shared, and an uncalled bet comes back', () => {
  const table = rigged([1000, 1000, 1000], ['2c 3d', 'Ac Kd', 'Ad Kc'], 'Qh Js 7d 8h 2s');
  table.act('fold');
  table.act('raise', 990);
  table.act('call');
  while (!table.result) { if (table.turn < 0) table.proceed(); else table.act('check'); }
  assert.deepEqual(table.seats.map((s) => s.stack), [1000, 1005, 995]);

  const other = rigged([1000, 1000, 1000], ['2c 3d', 'Ac Kd', 'Ad Kc'], 'Qh Js 7d 8h 2s');
  other.act('raise', 25);
  other.act('fold');
  other.act('fold');
  other.proceed();
  assert.deepEqual(other.seats.map((s) => s.stack), [1025, 995, 980]);
  assert.equal(other.result.showdown, false);
});

test('a short all-in does not let those who acted raise again', () => {
  const table = rigged([1000, 1000, 80], ['Ac Ad', 'Kc Kd', 'Qc Qd'], '2h 3s 7d 8h 9s');
  table.act('raise', 50);
  table.act('call');
  table.act('raise', 70); // all in, 20 more: less than a full raise
  assert.equal(table.turn, 0);
  assert.equal(table.legal().canRaise, false);
  table.act('call');
  table.act('call');
  assert.equal(table.turn, -1);
});

test('the big blind may still raise when everyone limps', () => {
  const table = rigged([1000, 1000, 1000], ['Ac Ad', 'Kc Kd', 'Qc Qd'], '2h 3s 7d 8h 9s');
  table.act('call');
  table.act('call');
  assert.equal(table.turn, 2);
  assert.ok(table.legal().canRaise && table.legal().call === 0);
  assert.deepEqual(table.seats.map((s, i) => table.position(i)), ['BTN', 'SB', 'BB']);
});

test('blinds rise every ten hands, until the starting stack is worth 10 of them', () => {
  assert.deepEqual([0, 9, 10, 25, 30, 500].map((n) => blindLevel(n, 50)), [1, 1, 1.5, 2, 3, 5]);
  assert.deepEqual([20, 100].map((stack) => blindLevel(500, stack)), [2, 10]);
  const table = new Table(Array(3).fill({ stack: 1000, style: 'balanced' }), 0, seeded(1), 30);
  table.deal();
  assert.deepEqual(table.seats.map((s) => s.stack), [1000, 985, 940]); // the last one also pays the ante
  assert.equal(table.legal().least, 60);
});

test('a flop suits the raiser when it is high and dry', () => {
  assert.ok(favour(hand('Ac 7d 2h')) > 0.8 && favour(hand('7c 6c 5c')) < 0.2);
});

test('opponents play by the rules, each in their own style, and do nothing silly', () => {
  const random = seeded(7);
  const seen = Object.fromEntries(Object.keys(STYLES).map((k) => [k, { hands: 0, played: 0, raised: 0, bets: 0, calls: 0, checks: 0, cbets: 0, chances: 0, airBets: 0, airChances: 0 }]));
  const kinds = Object.keys(STYLES);
  let flops = 0;
  const hands = Number(process.env.HANDS ?? 2500);
  for (let g = 0; g < hands; g += 1) {
    const n = 3 + (g % 6);
    const blind = [BB, 30, 200][g % 3];
    const depth = [10, 20, 50, 100][g % 4] * blind;
    const seats = Array.from({ length: n }, (_, i) => ({ stack: Math.round(depth * (0.5 + random())), style: kinds[(i + g) % 4] }));
    const table = new Table(seats, g % n, random, blind);
    playOut(table, random, (t, move) => {
      const s = t.seats[t.turn];
      const note = seen[s.style];
      const { call } = t.legal();
      const text = `${s.style} ${s.hole.map(cardName)} on ${t.board.map(cardName)}, pot ${t.pot}, to call ${call}`;
      assert.ok(!(move.act === 'fold' && call === 0), text);
      if (t.street === 0) {
        const at = place(s.hole);
        if (move.act === 'fold') assert.ok(at > 0.012, `folds a premium hand: ${text}`);
        if (move.act !== 'fold' && move.act !== 'check' && call > 0.5 * s.before) assert.ok(at < 0.6 || call < 0.4 * (t.pot + call), `plays junk for a big stack: ${text}`);
        return;
      }
      if (move.act === 'raise') note.bets += 1;
      else if (move.act === 'call') note.calls += 1;
      const mine = worth([...s.hole, ...t.board]);
      if (t.street === 1 && call === 0 && t.preflopRaiser === t.turn && t.live.length === 2 && favour(t.board) > 0.8) {
        const missed = mine < 0x1000000;
        note.chances += 1;
        note.cbets += move.act === 'raise' ? 1 : 0;
        if (missed) { note.airChances += 1; note.airBets += move.act === 'raise' ? 1 : 0; }
      }
      if (t.street === 3) {
        // Counts the hands that beat this one: the very best must not fold, the worst not call.
        const known = new Set([...s.hole, ...t.board]);
        const rest = HANDS.filter((x) => !known.has(x[0]) && !known.has(x[1]));
        const better = rest.filter((x) => worth([...x, ...t.board]) > mine).length / rest.length;
        if (move.act === 'fold') assert.ok(better > 0.01, `folds the best hand: ${text}`);
        if (move.act === 'call' && call > 0.5 * (t.pot - call)) assert.ok(better < 0.85, `calls with nothing: ${text}`);
      }
    });
    flops += table.board.length ? 1 : 0;
    for (const s of table.seats) {
      const pre = s.history.filter((m) => m.street === 0);
      seen[s.style].hands += 1;
      seen[s.style].played += pre.some((m) => ['limp', 'call', 'raise', 'allin'].includes(m.kind)) ? 1 : 0;
      seen[s.style].raised += pre.some((m) => ['raise', 'allin'].includes(m.kind)) ? 1 : 0;
    }
  }
  const rate = (k, a, b) => seen[k][a] / seen[k][b];
  if (process.env.SHOW) {
    console.log(`flops ${(flops / hands).toFixed(2)}`);
    for (const k of kinds) console.log(k, Object.entries({ played: rate(k, 'played', 'hands'), raised: rate(k, 'raised', 'hands'), betsPerCall: rate(k, 'bets', 'calls'), cbet: rate(k, 'cbets', 'chances'), airCbet: rate(k, 'airBets', 'airChances') }).map(([a, b]) => `${a} ${b.toFixed(2)}`).join('  '));
  }
  assert.ok(rate('tight', 'played', 'hands') < rate('balanced', 'played', 'hands'));
  assert.ok(rate('balanced', 'played', 'hands') < rate('aggressive', 'played', 'hands'));
  assert.ok(rate('caller', 'raised', 'hands') < 0.6 * rate('balanced', 'raised', 'hands'));
  assert.ok(rate('aggressive', 'bets', 'calls') > 1.5 * rate('caller', 'bets', 'calls'));
  assert.ok(rate('aggressive', 'airBets', 'airChances') > 0.7, 'bets good boards without a hit');
  assert.ok(rate('tight', 'airBets', 'airChances') < 0.55);
});

test('opponents do not look at hidden cards', () => {
  const make = (villain) => {
    const table = rigged([1000, 1000, 1000], ['2c 3d', 'Ac 9d', villain], 'Ah Js 7d 8h 2s');
    table.act('fold');
    table.act('raise', 25);
    table.act('call');
    table.proceed();
    return equity(table, 1, seeded(3));
  };
  assert.equal(make('As Ad'), make('6c 5h'));
});
