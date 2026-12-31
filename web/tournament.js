// A tournament for one table: who is still in, who is out, and how the blinds rise.
// It is a plain object, so that it can be kept between visits. Seat 0 is the player's.

import { drawStyles } from './bots.js';

/** Chips to the first big blind. Every level keeps whole chips, also for the small blind. */
export const UNIT = 20;

/** How many hands each level lasts, and the blinds against the first level. */
export const LEVEL_HANDS = 10;
const LEVELS = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20];

/** `stack` is in big blinds. `rising` says whether the blinds go up, `shown` whether styles are seen. */
export function newGame({ players, stack, shown, rising }, random = Math.random) {
  const chips = stack * UNIT;
  const seats = [{ stack: chips }, ...drawStyles(players - 1, random).map((style) => ({ stack: chips, style }))];
  return { unit: UNIT, stack, shown, rising, seats, button: Math.floor(random() * players), hands: 0 };
}

/** The seats that still have chips. */
export const alive = (game) => game.seats.map((_, i) => i).filter((i) => game.seats[i].stack > 0);

/** The blinds after so many hands. They stop when all chips together are worth 40 big blinds. */
export function level(game, hands = game.hands, every = LEVEL_HANDS) {
  if (!game.rising) return 1;
  const open = LEVELS.filter((x) => (game.stack * game.seats.length) / x >= 40);
  return open[Math.min(Math.floor(hands / every), open.length - 1)];
}

/** The game after a hand that left these chips, by seat. `place` is set once it is over for the player. */
export function afterHand(game, stacks) {
  const n = game.seats.length;
  const seats = game.seats.map((s, i) => ({ ...s, stack: stacks[i] }));
  const next = { ...game, seats, hands: game.hands + 1 };
  for (let k = 1; k <= n; k += 1) {
    next.button = (game.button + k) % n;
    if (stacks[next.button] > 0) break;
  }
  const left = alive(next).length;
  if (stacks[0] === 0) {
    // Of those who went out in the same hand, whoever had more before it places higher.
    const better = game.seats.filter((s, i) => i > 0 && s.stack > game.seats[0].stack && stacks[i] === 0).length;
    next.place = left + better + 1;
  } else if (left === 1) next.place = 1;
  return next;
}
