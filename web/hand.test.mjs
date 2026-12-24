// Run with: node --test web/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Hand, grade, replay } from './hand.js';
import { explain } from './why.js';

const dir = process.env.DATA ?? new URL('./data/', import.meta.url).pathname;
const problems = readdirSync(dir)
  .filter((f) => /^[0-9a-f]+\.json$/.test(f))
  .map((f) => JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')));

/** Visits every line of a problem and calls `check` with the table at its end. */
function everyLine(problem, check, onDecision = () => {}) {
  const visit = (choices) => {
    const hand = replay(problem, choices);
    if (hand.over) return check(hand, choices);
    onDecision(hand);
    hand.node.options.forEach((_, i) => visit([...choices, i]));
  };
  visit([]);
}

/** Where a call leads straight to the showdown, its EV follows from the equity alone. */
function checkEquity(hand) {
  const { eq, options, street, pot } = hand.node;
  if (street > 0) assert.ok(eq >= 0 && eq <= 1, `equity ${eq}`);
  for (const o of options) if (['bet', 'raise', 'allin'].includes(o.act) && o.fold != null) assert.ok(o.fold >= 0 && o.fold <= 1);
  const call = options.find((o) => o.act === 'call');
  if (eq == null || call?.next.how !== 'showdown') return;
  const owed = Math.max(...hand.bets) - hand.bets[hand.hero];
  const pays = Math.min(owed, hand.stacks[hand.hero]);
  const ev = eq * (pot - (owed - pays) + pays) - pays;
  assert.ok(Math.abs(ev - call.ev) < 0.02 * pot, `equity ${eq} gives ${ev}, the solver says ${call.ev}`);
}

test('there are problems to check', () => assert.ok(problems.length > 0));

for (const problem of problems) {
  test(`${problem.id}: chips, pots and results add up on every line`, () => {
    everyLine(problem, (hand, choices) => {
      const { hero, stacks, node, pot } = hand;
      const others = hand.folded.map((f, i) => i).filter((i) => i !== hero && !hand.folded[i]);
      // Chips are neither made nor lost.
      const total = stacks.reduce((a, b) => a + b, 0) + pot;
      assert.ok(Math.abs(total - problem.players * problem.stack) < 1e-6, `${choices}: ${total}`);
      if (node.how === 'stop') {
        assert.ok(['three_way', 'off_line', 'preflop_only'].includes(node.why));
        assert.equal(hand.street, 0);
        assert.equal(others.length, node.why === 'three_way' ? 2 : 1);
        return;
      }
      // The generator's result matches the table. Uncalled chips go back first.
      const ante = hero === problem.players - 1 ? 1 : 0;
      const start = problem.stack - ante;
      const back = Math.max(0, hand.bets[hero] - Math.max(...hand.bets.filter((_, i) => i !== hero)));
      const over = hand.bets.map((b) => b).sort((a, b) => b - a);
      const contested = pot - (over[0] - over[1]);
      const won = { hero: contested, split: contested / 2, villain: 0 }[node.win];
      const net = stacks[hero] + back + won - start;
      assert.ok(Math.abs(net - node.net) < 0.03, `${choices}: ${net} against ${node.net}`);
      if (node.how === 'showdown') assert.deepEqual(others, [node.seat]);
    }, (hand) => {
      const { options, pot } = hand.node;
      assert.ok(Math.abs(pot - hand.pot) < 0.02, `pot ${pot} against ${hand.pot}`);
      checkEquity(hand);
      options.forEach((_, i) => {
        hand.decisions = [];
        const { node, folded, bets, stacks, labels } = hand;
        Object.assign(hand, { folded: [...folded], bets: [...bets], stacks: [...stacks], labels: [...labels] });
        hand.choose(i);
        const text = explain(hand.decisions[0]).join(' ');
        assert.ok(text.length > 20 && !/undefined|NaN|null|Infinity/.test(text), text);
        Object.assign(hand, { node, folded, bets, stacks, labels });
      });
      const sum = options.reduce((a, o) => a + o.f, 0);
      assert.ok(Math.abs(sum - 1) < 0.01, `frequencies add up to ${sum}`);
      // Whatever GTO does is close to the best EV.
      const best = Math.max(...options.map((o) => o.ev));
      for (const o of options) {
        const limit = (hand.street === 0 ? 0.05 : 0.02) * pot;
        if (o.f >= 0.01) assert.ok(best - o.ev <= limit + 1e-9, `${o.act} ${o.f} ${o.ev} against ${best}`);
      }
    });
  });
}

test('grades by EV lost, more gently before the flop', () => {
  const node = (street) => ({ street, pot: 10, options: [{ ev: 2, f: 0.9 }, { ev: 1.7, f: 0.1 }, { ev: 0, f: 0 }] });
  assert.equal(grade(node(1), 0).mark, 'best');
  assert.deepEqual([grade(node(1), 1).mark, grade(node(0), 1).mark], ['small', 'mixed']);
  assert.deepEqual([grade(node(1), 2).mark, grade(node(0), 2).mark], ['big', 'small']);
  assert.equal(grade(node(0), 1).loss, 0);
});

test('never calls an option GTO does not take right, however close its EV', () => {
  for (const street of [0, 1, 2, 3]) {
    const node = { street, pot: 10, options: [{ ev: 2, f: 1 }, { ev: 2, f: 0 }, { ev: 1.95, f: 0.004 }, { ev: 1.95, f: 0.03 }] };
    assert.deepEqual([0, 1, 2, 3].map((i) => grade(node, i).mark), ['best', 'never', 'never', 'mixed']);
  }
});

test('calling before a raise is a limp', () => {
  const tree = { t: 'act', seat: 0, act: 'call', to: 0, next: { t: 'act', seat: 1, act: 'raise', to: 4, next: { t: 'act', seat: 0, act: 'call', to: 0, next: {} } } };
  const hand = new Hand({ players: 3, stack: 20, hero: 2, tree });
  hand.step();
  assert.equal(hand.labels[0], '림프');
  hand.step();
  hand.step();
  assert.equal(hand.labels[0], '콜');
});

test('the big blind pays the ante on top of the blind', () => {
  const hand = new Hand({ players: 3, stack: 20, hero: 0, tree: {} });
  assert.deepEqual(hand.stacks, [20, 19.5, 18]);
  assert.equal(hand.pot, 2.5);
});
