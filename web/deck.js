// Cards as numbers from 0 to 51 (rank * 4 + suit), and what hands are worth.

const RANK_NAMES = '23456789TJQKA';
const SUIT_NAMES = 'cdhs';

export const cardName = (c) => RANK_NAMES[c >> 2] + SUIT_NAMES[c & 3];

/** The highest straight in a set of ranks, as the bit number of its top card, or -1. */
function straightTop(mask) {
  const m = (mask << 1) | ((mask >> 12) & 1); // the ace is also the lowest card
  const run = m & (m >> 1) & (m >> 2) & (m >> 3) & (m >> 4);
  return run ? 31 - Math.clz32(run) + 3 : -1;
}

const top = (mask) => 31 - Math.clz32(mask);

/** The `n` highest ranks of a set, packed into one number. */
function kickers(mask, n) {
  let out = 0;
  for (let i = 0; i < n; i += 1) {
    const r = mask ? top(mask) : 0;
    out = out * 16 + r;
    mask &= ~(1 << r);
  }
  return out;
}

/** The worth of the best five of 5 to 7 cards: more is better, equal is a split. */
export function worth(cards) {
  const count = new Uint8Array(13);
  const suits = [0, 0, 0, 0];
  let all = 0;
  for (const c of cards) {
    count[c >> 2] += 1;
    suits[c & 3] |= 1 << (c >> 2);
    all |= 1 << (c >> 2);
  }
  const of = (n) => {
    let mask = 0;
    for (let r = 0; r < 13; r += 1) if (count[r] === n) mask |= 1 << r;
    return mask;
  };
  const rate = (kind, detail) => kind * 0x1000000 + detail;
  const bits = (x) => { let n = 0; for (; x; x &= x - 1) n += 1; return n; };
  const flush = suits.find((s) => bits(s) >= 5);
  if (flush) {
    const s = straightTop(flush);
    if (s >= 0) return rate(8, s);
  }
  const quads = of(4);
  if (quads) return rate(7, top(quads) * 16 + top(all & ~quads));
  const trips = of(3);
  const pairs = of(2);
  if (trips) {
    const t = top(trips);
    const rest = (trips & ~(1 << t)) | pairs;
    if (rest) return rate(6, t * 16 + top(rest));
  }
  if (flush) return rate(5, kickers(flush, 5));
  const s = straightTop(all);
  if (s >= 0) return rate(4, s);
  if (trips) return rate(3, top(trips) * 256 + kickers(all & ~trips, 2));
  if (pairs) {
    const a = top(pairs);
    const rest = pairs & ~(1 << a);
    if (rest) {
      const b = top(rest);
      return rate(2, a * 256 + b * 16 + top(all & ~(1 << a) & ~(1 << b)));
    }
    return rate(1, a * 4096 + kickers(all & ~pairs, 3));
  }
  return rate(0, kickers(all, 5));
}

/** A rough order of starting hands, after Bill Chen's formula. */
function chen(a, b) {
  const [hi, lo] = [Math.max(a >> 2, b >> 2), Math.min(a >> 2, b >> 2)];
  const base = (r) => [10, 8, 7, 6][12 - r] ?? (r + 2) / 2;
  if (hi === lo) return Math.max(5, base(hi) * 2) + hi / 100;
  const gap = hi - lo - 1;
  let x = base(hi) - ([0, 1, 2, 4][gap] ?? 5);
  if ((a & 3) === (b & 3)) x += 2;
  if (gap <= 1 && hi < 10) x += 1;
  return x + hi / 100 + lo / 1000;
}

/** All 1,326 starting hands, best first. */
export const HANDS = [];
for (let a = 1; a < 52; a += 1) for (let b = 0; b < a; b += 1) HANDS.push([a, b]);
HANDS.sort((x, y) => chen(...y) - chen(...x));

const places = new Map(HANDS.map(([a, b], i) => [a * 52 + b, i / HANDS.length]));

/** Where a starting hand stands among all: 0 is the best, close to 1 the worst. */
export const place = ([a, b]) => places.get(Math.max(a, b) * 52 + Math.min(a, b));

/** The first `n` cards of a shuffled deck. */
export function shuffle(n, random) {
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 0; i < n; i += 1) {
    const j = i + Math.floor(random() * (52 - i));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck.slice(0, n);
}
