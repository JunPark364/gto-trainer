// Rules about players and their records, shared by the app and the server.

/** The id as it is stored, or null if it can't be one. Case and spaces around it don't matter. */
export function cleanName(text) {
  const name = String(text).normalize('NFC').trim().toLowerCase();
  return /^[\p{L}\p{N}_-]{2,20}$/u.test(name) ? name : null;
}

const MARK_NAMES = ['best', 'mixed', 'never', 'small', 'big'];
const isStreet = (x) => Number.isInteger(x) && x >= 0 && x <= 3;
const isAmount = (x) => Number.isFinite(x) && x >= 0 && x < 10000;

/** A finished hand with only the fields that belong in it, or null if it is not one. */
export function cleanHand(x) {
  if (!x || typeof x !== 'object') return null;
  const { key, id, at, choices, marks, loss, byStreet } = x;
  const ok = /^[\w-]{8,40}$/.test(key) && /^[0-9a-f]{1,16}$/.test(id) && Number.isSafeInteger(at) && at > 0
    && Array.isArray(choices) && choices.length <= 40 && choices.every((c) => Number.isInteger(c) && c >= 0 && c < 10)
    && Array.isArray(marks) && marks.length === choices.length
    && marks.every((m) => Array.isArray(m) && m.length === 2 && isStreet(m[0]) && MARK_NAMES.includes(m[1]))
    && isAmount(loss) && Array.isArray(byStreet) && byStreet.length === 4 && byStreet.every(isAmount);
  return ok ? { key, id, at, choices, marks, loss, byStreet } : null;
}

/** A choice is right when GTO makes it too, often or now and then. */
export const isRight = (mark) => mark === 'best' || mark === 'mixed';
export const allRight = (hand) => hand.marks.every(([, mark]) => isRight(mark));

/** Totals over many hands: decisions, right ones and EV lost, for all streets and for each. */
export function summary(hands) {
  const streets = [0, 1, 2, 3].map(() => ({ decisions: 0, right: 0, loss: 0 }));
  for (const hand of hands) {
    for (const [street, mark] of hand.marks) {
      streets[street].decisions += 1;
      streets[street].right += isRight(mark) ? 1 : 0;
    }
    hand.byStreet.forEach((v, i) => { streets[i].loss += v; });
  }
  const sum = (field) => streets.reduce((a, s) => a + s[field], 0);
  return { hands: hands.length, decisions: sum('decisions'), right: sum('right'), loss: sum('loss'), streets };
}
