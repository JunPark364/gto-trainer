// Run with: node --test web/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Hand, grade, replay } from './hand.js';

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

test('there are problems to check', () => assert.ok(problems.length > 0));

for (const problem of problems) {
  test(`${problem.id}: chips, pots and results add up on every line`, () => {
    everyLine(problem, (hand, choices) => {
      const { hero, stacks, node, pot } = hand;
      const others = hand.folded.map((f, i) => i).filter((i) => i !== hero && !hand.folded[i]);
      // Chips are neither made nor lost.
      const total = stacks.reduce((a, b) => a + b, 0) + pot;
      assert.ok(Math.abs(total - problem.players * problem.stack) < 1e-6, `${choices}: ${total}`);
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
      const sum = options.reduce((a, o) => a + o.f, 0);
      assert.ok(Math.abs(sum - 1) < 0.01, `frequencies add up to ${sum}`);
      // Whatever the solver does often is close to its best EV.
      const best = Math.max(...options.map((o) => o.ev));
      for (const o of options) {
        if (hand.street > 0 && o.f > 0.5) assert.ok(best - o.ev < 0.05 * pot, `${o.act} ${o.f} ${o.ev} against ${best}`);
      }
    });
  });
}

test('grades by EV lost, more gently before the flop', () => {
  const node = (street) => ({ street, pot: 10, options: [{ ev: 2, f: 0.9 }, { ev: 1.7, f: 0.1 }, { ev: 0, f: 0 }] });
  assert.equal(grade(node(1), 0).mark, 'best');
  assert.deepEqual([grade(node(1), 1).mark, grade(node(0), 1).mark], ['small', 'close']);
  assert.deepEqual([grade(node(1), 2).mark, grade(node(0), 2).mark], ['big', 'small']);
  assert.equal(grade(node(0), 1).loss, 0);
});

test('the big blind pays the ante on top of the blind', () => {
  const hand = new Hand({ players: 3, stack: 20, hero: 0, tree: {} });
  assert.deepEqual(hand.stacks, [20, 19.5, 18]);
  assert.equal(hand.pot, 2.5);
});
