// The pieces both ways of playing are drawn with.

import { num } from './hand.js';

const app = document.getElementById('app');
const SUITS = { c: '♣', d: '♦', h: '♥', s: '♠' };
export const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

export const h = (tag, cls, ...kids) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...kids.filter((k) => k != null && k !== false));
  return el;
};

export const button = (cls, onclick, ...kids) => {
  const el = h('button', cls, ...kids);
  el.type = 'button';
  el.addEventListener('click', onclick);
  return el;
};

function card(name, size = '') {
  if (!name) return h('span', `card back ${size}`);
  const el = h('span', `card ${name[1]} ${size}`, h('b', '', name[0] === 'T' ? '10' : name[0]), h('i', '', SUITS[name[1]]));
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', name);
  return el;
}

export const cards = (names, size) => h('span', 'cards', ...names.map((c) => card(c, size)));
export const bb = (x) => `${num(x)}BB`;
export const signed = (x) => (x > 0 ? `+${num(x)}` : num(x)) + 'BB';

export function show(...kids) {
  app.replaceChildren(...kids);
  scrollTo(0, 0);
}

/** One seat at the round table. The player is at the bottom and the others follow clockwise. */
function seat(view, i) {
  const { hero, seats, dealer } = view;
  const s = seats[i];
  const n = seats.length;
  const angle = Math.PI / 2 + ((i - hero + n) % n) * ((2 * Math.PI) / n);
  const x = Math.cos(angle);
  const state = [i === hero && 'hero', s.name && 'named', s.folded && 'out', s.active && 'active', s.won && 'won', s.gone && 'gone'].filter(Boolean).join(' ');
  const backs = s.backs ?? (i !== hero && !s.folded);
  const el = h('li', `seat ${state}`,
    i !== hero && backs && !s.cards && h('span', 'backs', h('i'), h('i')),
    s.kind && h('span', `kind ${s.kind.id}`, s.kind.tag),
    s.name ? h('span', 'who', h('b', '', s.name), s.pos && ` ${s.pos}`) : h('span', 'pos', i === hero ? `나 ${s.pos}` : s.pos),
    s.cards && cards(s.cards, 'tiny'),
    (!s.cards || s.name) && h('span', 'chips', s.chips),
    h('span', 'did', s.did),
    (s.dealer ?? i === dealer) && h('span', 'dealer', 'D'),
    s.said && h('span', `said ${x < -0.3 ? 'left' : x > 0.3 ? 'right' : ''}`, s.said));
  el.style.left = `${50 + 41 * x}%`;
  el.style.top = `${50 + 41 * Math.sin(angle)}%`;
  return el;
}

export const seatList = (view) => h('ul', 'seats', ...view.seats.map((_, i) => seat(view, i)));

/** What lies in the middle of the table. */
export function tableBoard({ street, board, pot }) {
  const slots = [...board.map((c) => card(c, 'mid')), ...Array(5 - board.length).fill(0).map(() => h('span', 'card mid empty'))];
  return h('div', 'middle',
    h('p', 'street', street),
    h('div', 'board', ...slots),
    h('p', 'pot', '팟 ', h('strong', '', pot)));
}

/** The whole screen of a hand being played. */
export function tableView(view) {
  return h('section', 'table',
    h('div', 'bar', ...view.bar),
    h('div', 'ring',
      h('div', 'felt'),
      tableBoard(view),
      seatList(view)),
    h('div', 'me',
      h('div', 'mine', cards(view.hole, 'big'), h('p', 'status', view.status)),
      h('div', 'choices', ...view.choices)));
}
