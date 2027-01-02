// Rules of the home game that the app and the server share.

/** Chips to the first big blind: the game starts at 100/200. */
export const CHIPS = 200;
export const MAX_PLAYERS = 8;
export const MIN_PLAYERS = 2;
export const BLIND_HANDS = 6; // how many hands each level of a tournament lasts
export const NAME_LENGTH = 3;
export const STACKS = [20, 50, 100, 200];
export const TIMES = [15, 30, 60, 0]; // seconds to think, 0 for no limit

export const PHRASES = ['왔다', '너 일루와', '쉽냐?', '어렵냐?', '스퀴즈!!!', '굿폴드', '나이스핸드', '까베이', '머함?', '엄', '아 예?', '잘하냐?', '시발', 'ㅋㅋㅋㅋ'];
export const CHAT_MS = 5000; // between two phrases of one player

const RAISES = [30, 50, 70, 100, 150];

const letters = (text) => [...text];

/** The name as it is shown at the table, or null if it can't be one. */
export function cleanSeatName(text) {
  const name = String(text ?? '').normalize('NFC').trim();
  return /^[\p{L}\p{N}]+$/u.test(name) && letters(name).length <= NAME_LENGTH ? name : null;
}

/** `cash` is a ring game, otherwise it is a tournament. `seats` counts people and computers. Null if these are not settings. */
export function cleanSettings(x) {
  const ok = x && typeof x.cash === 'boolean' && STACKS.includes(x.stack) && TIMES.includes(x.time) && typeof x.ante === 'boolean'
    && Number.isInteger(x.seats) && x.seats >= MIN_PLAYERS && x.seats <= MAX_PLAYERS;
  return ok ? { cash: x.cash, stack: x.stack, time: x.time, ante: x.ante, seats: x.seats } : null;
}

/** The raises on offer, as totals for the street. Sizes that would take the whole stack are left out. */
export function raiseSizes({ pot, high, call, least, most, blind }) {
  const unit = blind / 2;
  const list = [];
  for (const part of RAISES) {
    // A raise by a share of the pot counts the call first.
    const wanted = Math.round((high + ((pot + call) * part) / 100) / unit) * unit;
    const to = Math.max(least, wanted);
    if (to >= most || list.some((x) => x.to === to)) continue;
    list.push({ name: wanted < least ? '최소' : `${part}%`, to });
  }
  return list;
}
