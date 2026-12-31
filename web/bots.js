// The opponents of free play. Each decision weighs the hand's equity, position, board and price,
// and then draws an action by chance. A style shifts how often, never whether it makes sense.
// They see only what a player at the table would see.

import { HANDS, place, worth } from './deck.js';

/**
 * open: hands played, against a sound range. raise: how many of those are raised, not limped.
 * three: re-raises. defend: calls before the flop. value, bluff, barrel, cbet, float: how often it
 * bets good hands, bets bad ones, keeps bluffing, bets after raising before the flop, bluff-raises.
 * margin: equity it wants beyond the price of a call.
 */
export const STYLES = {
  tight: { name: '타이트형', tag: '타이트', open: 0.65, raise: 0.97, three: 0.6, defend: 0.65, value: 0.8, bluff: 0.05, barrel: 0.2, cbet: 0.4, float: 0, margin: 0.05 },
  balanced: { name: '균형형', tag: '균형', open: 1, raise: 0.97, three: 1, defend: 1, value: 0.82, bluff: 0.16, barrel: 0.35, cbet: 0.6, float: 0.04, margin: 0.01 },
  aggressive: { name: '공격형', tag: '공격', open: 1.4, raise: 1, three: 1.8, defend: 1.1, value: 0.92, bluff: 0.34, barrel: 0.55, cbet: 0.88, float: 0.1, margin: 0 },
  caller: { name: '콜 많은 형', tag: '콜', open: 1.5, raise: 0.35, three: 0.4, defend: 1.8, value: 0.5, bluff: 0.04, barrel: 0.1, cbet: 0.25, float: 0, margin: -0.06 },
};

/** Share of hands worth opening, by how many players are still to act (the blinds included). */
const OPEN = [0, 0.62, 0.48, 0.33, 0.26, 0.22, 0.19, 0.17];

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
/** Close to 1 when `x` is well above `line`, close to 0 when well below, and exactly so far away. */
const above = (x, line, blur) => (x > line + 4 * blur ? 1 : x < line - 4 * blur ? 0 : 1 / (1 + Math.exp((line - x) / blur)));

/** The share of hands others would expect of a seat, from what it did before the flop. */
function range(table, i) {
  const s = table.seats[i];
  const moves = s.history.filter((m) => m.street === 0);
  const last = moves[moves.length - 1];
  if (!last || last.kind === 'check') return 1;
  if (last.kind === 'limp') return 0.55;
  if (last.kind === 'call') return last.raises > 1 ? 0.12 : 0.32;
  if (last.raises >= 3) return 0.04;
  if (last.raises === 2) return 0.09;
  const n = table.size;
  const behind = (table.button + 2 - i + 2 * n) % n;
  return last.kind === 'allin' && s.before > 15 * table.blind ? 0.15 : clamp(OPEN[behind] ?? 0.2, 0.17, 0.5);
}

/** The chance to win against everyone left, given what they have done so far. A split counts half. */
export function equity(table, me, random, rounds = 320) {
  const { board, seats } = table;
  const mine = seats[me].hole;
  const rivals = seats.map((_, i) => i).filter((i) => i !== me && !seats[i].folded).map((i) => ({
    hands: Math.max(30, Math.round(range(table, i) * HANDS.length)),
    // Bets and calls after the flop make a good hand likelier.
    signs: seats[i].history.filter((m) => m.street > 0).reduce((a, m) => a + ({ bet: 0.5, raise: 0.9, allin: 0.9, call: 0.35 }[m.kind] ?? 0), 0),
  }));
  let won = 0;
  const used = new Uint8Array(52);
  for (let k = 0; k < rounds; k += 1) {
    used.fill(0);
    for (const c of mine) used[c] = 1;
    for (const c of board) used[c] = 1;
    const held = rivals.map(({ hands, signs }) => {
      const draw = () => {
        for (let t = 0; t < 60; t += 1) {
          const hand = HANDS[Math.floor(random() * hands)];
          if (!used[hand[0]] && !used[hand[1]]) return hand;
        }
        return HANDS.find((x) => !used[x[0]] && !used[x[1]]);
      };
      let hand = draw();
      for (let left = signs; left > 0; left -= 1) {
        if (random() >= left) break;
        const other = draw();
        if (worth([...other, ...board]) > worth([...hand, ...board])) hand = other;
      }
      used[hand[0]] = 1;
      used[hand[1]] = 1;
      return hand;
    });
    const full = [...board];
    while (full.length < 5) {
      const c = Math.floor(random() * 52);
      if (!used[c]) { used[c] = 1; full.push(c); }
    }
    const my = worth([...mine, ...full]);
    let ties = 0;
    let beaten = false;
    for (const hand of held) {
      const x = worth([...hand, ...full]);
      if (x > my) { beaten = true; break; }
      if (x === my) ties += 1;
    }
    if (!beaten) won += 1 / (1 + ties);
  }
  return won / rounds;
}

/** How well a flop suits whoever raised before it, from 0 (low and connected) to 1 (high and dry). */
export function favour(board) {
  const ranks = board.slice(0, 3).map((c) => c >> 2).sort((a, b) => b - a);
  const suits = new Set(board.slice(0, 3).map((c) => c & 3)).size;
  let x = { 12: 0.85, 11: 0.85, 10: 0.7, 9: 0.55 }[ranks[0]] ?? 0.3;
  if (ranks[0] === ranks[1] || ranks[1] === ranks[2]) x += 0.1;
  else if (ranks[0] - ranks[2] <= 4) x -= 0.25;
  if (suits === 1) x -= 0.2;
  if (suits === 3) x += 0.05;
  return clamp(x, 0, 1);
}

/** To the nearest half big blind. */
const neat = (table, x) => Math.round(x / (table.blind / 2)) * (table.blind / 2);

/** A bet of this share of the pot, or everything when little would be left. */
function bet(table, share) {
  const { most } = table.legal();
  const to = Math.max(table.blind, table.pot * share);
  return { act: 'raise', to: to > 0.6 * most ? most : neat(table, to) };
}

function raiseTo(table, to) {
  const { most } = table.legal();
  return { act: 'raise', to: to > 0.45 * most ? most : neat(table, to) };
}

function beforeFlop(table, me, style, random) {
  const s = table.seats[me];
  const { call, canRaise, most } = table.legal();
  const at = place(s.hole);
  const suited = (s.hole[0] & 3) === (s.hole[1] & 3);
  const n = table.size;
  const behind = (table.button + 2 - me + 2 * n) % n;
  const bigBlind = behind === 0;
  const within = (share) => random() < above(share, at, 0.08 * share + 0.004);
  const depth = most / table.blind;
  const limpers = table.seats.filter((x) => x.label === 'limp').length;

  if (table.raises === 0) {
    if (bigBlind) return canRaise && within(0.12 * style.three) ? raiseTo(table, (3 + limpers) * table.blind) : { act: 'check' };
    const share = clamp(OPEN[behind] * style.open * (limpers ? 0.75 : 1), 0, 0.85);
    // With a short stack the only raise is all in, with somewhat fewer hands.
    if (depth <= 12) {
      return within(share * 0.75) ? { act: 'raise', to: most } : { act: 'fold' };
    }
    if (!within(share)) {
      // The small blind, or a place behind limpers, is cheap.
      const cheap = (behind === 1 || limpers > 0) && within(Math.min(0.9, share * 1.5));
      return cheap && random() < 0.4 * style.open ** 3 ? { act: 'call' } : { act: 'fold' };
    }
    if (random() < style.raise || (at < 0.04 && random() < 0.7)) return raiseTo(table, ((behind === 1 ? 3 : 2.3) + limpers) * table.blind);
    return { act: 'call' };
  }

  const need = call / (table.pot + call);
  const deep = call < 0.25 * most;
  if (table.raises === 1) {
    const opener = (table.button + 2 - table.raiser + 2 * n) % n;
    const loose = clamp(OPEN[opener] ?? 0.2, 0.17, 0.5) / 0.26; // an early raise is stronger
    if (canRaise && within(0.055 * style.three * Math.sqrt(loose))) {
      return raiseTo(table, table.high * (behind <= 1 ? 3.8 : 3.1) + (table.live.length > 4 ? table.blind : 0));
    }
    if (deep) {
      // Now and then a hand that is just too weak to call makes a good bluff.
      const line = clamp((bigBlind ? 0.5 : 0.17) * style.defend * Math.sqrt(loose) * clamp(0.3 / need, 0.5, 1.4), 0, 0.85);
      if (canRaise && suited && at > line && at < line * 1.6 && random() < 0.07 * style.three && depth > 25) return raiseTo(table, table.high * 3.3);
      return within(line) ? { act: 'call' } : { act: 'fold' };
    }
  } else {
    if (canRaise && within(0.022 * Math.sqrt(style.three))) return random() < 0.85 || !deep ? raiseTo(table, table.high * 2.3) : { act: 'call' };
    if (deep) return within(0.075 * Math.sqrt(style.defend) * clamp(0.3 / need, 0.6, 2)) ? { act: 'call' } : { act: 'fold' };
  }
  // A large part of the stack is at stake: go by the equity, but not with junk.
  if (at > 0.55 && need > 0.35) return { act: 'fold' };
  const eq = equity(table, me, random, 1500);
  // Queens and better never give up here.
  if (at > 0.0136 && random() >= above(eq, need + 0.03 + style.margin * 0.7, 0.012)) return { act: 'fold' };
  return canRaise && call > 0.4 * most ? { act: 'raise', to: most } : { act: 'call' };
}

function afterFlop(table, me, style, random) {
  const s = table.seats[me];
  const { call, canRaise, most } = table.legal();
  const { street, pot, board } = table;
  const others = table.live.length - 1;
  const eq = equity(table, me, random);
  const good = 0.25 + 0.7 / (others + 1); // 60% against one, 48% against two
  const wet = 1 - favour(board);

  if (call === 0) {
    if (!canRaise) return { act: 'check' };
    const chance = (p) => random() < p;
    if (eq > good) {
      // Very strong hands sometimes wait.
      const p = eq > 0.93 && street < 3 ? style.value * 0.75 : style.value;
      return chance(p) ? bet(table, [0.5, 0.7, 0.7, 1][Math.floor(random() * 4)] - (wet < 0.3 && street === 1 ? 0.2 : 0)) : { act: 'check' };
    }
    const last = !table.live.some((x) => x !== s && !x.acted && x.stack > 0);
    const seatEdge = last ? 1.25 : 0.85;
    if (street === 1 && table.preflopRaiser === me) {
      const p = style.cbet * (0.35 + 0.8 * favour(board)) * [1, 1, 0.5][others] * (last ? 1.1 : 0.9);
      return chance(others > 2 ? style.cbet * 0.12 : p) ? bet(table, favour(board) > 0.6 ? 0.3 : 0.5) : { act: 'check' };
    }
    // A middling hand would rather see a cheap showdown.
    const middling = eq > good - 0.2 && street > 1;
    const betBefore = s.history.some((m) => m.street === street - 1 && ['bet', 'raise'].includes(m.kind));
    const p = (betBefore ? style.barrel : style.bluff) * seatEdge * (others === 1 ? 1 : 0.3) * (middling ? 0.35 : 1);
    return chance(p) ? bet(table, random() < 0.5 ? 0.5 : 0.7) : { act: 'check' };
  }

  const need = call / (pot + call);
  const strong = good + 0.17;
  if (canRaise && eq > strong && random() < style.value * 0.65) return raiseTo(table, table.high * 2.6 + (pot - table.high) * 0.2);
  // Cards to come can win more than the pot, but only while there is something left to bet.
  const hope = street < 3 && call < 0.4 * most ? 0.03 : 0;
  // Nobody pays off a very large bet on a hunch.
  const caution = Math.max(0, call / pot - 0.8) * 0.03;
  if (random() < above(eq, need + style.margin - hope + caution, 0.015)) return { act: 'call' };
  if (canRaise && others === 1 && call < 0.2 * most && most > 3 * pot && random() < style.float) return raiseTo(table, table.high * 2.8);
  return { act: 'fold' };
}

/** What the seat whose turn it is does: { act, to }. */
export function decide(table, random = Math.random) {
  const me = table.turn;
  const style = STYLES[table.seats[me].style];
  return (table.street === 0 ? beforeFlop : afterFlop)(table, me, style, random);
}

const DEALT = ['aggressive', 'aggressive', 'tight', 'balanced', 'caller'];

/** Styles for `n` opponents: at least one aggressive and one tight, the rest by chance. */
export function drawStyles(n, random = Math.random) {
  const list = ['aggressive', 'tight'].slice(0, n);
  while (list.length < n) list.push(drawStyle(random));
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export const drawStyle = (random = Math.random) => DEALT[Math.floor(random() * DEALT.length)];
