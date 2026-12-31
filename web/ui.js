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
  const state = [i === hero && 'hero', s.folded && 'out', s.active && 'active', s.won && 'won', s.gone && 'gone'].filter(Boolean).join(' ');
  const el = h('li', `seat ${state}`,
    i !== hero && !s.folded && !s.cards && h('span', 'backs', h('i'), h('i')),
    s.kind && h('span', `kind ${s.kind.id}`, s.kind.tag),
    h('span', 'pos', i === hero ? `나 ${s.pos}` : s.pos),
    s.cards ? cards(s.cards, 'tiny') : h('span', 'chips', s.chips),
    h('span', 'did', s.did),
    i === dealer && h('span', 'dealer', 'D'));
  el.style.left = `${50 + 41 * Math.cos(angle)}%`;
  el.style.top = `${50 + 41 * Math.sin(angle)}%`;
  return el;
}

/** The whole screen of a hand being played. */
export function tableView(view) {
  const slots = [...view.board.map((c) => card(c, 'mid')), ...Array(5 - view.board.length).fill(0).map(() => h('span', 'card mid empty'))];
  return h('section', 'table',
    h('div', 'bar', ...view.bar),
    h('div', 'ring',
      h('div', 'felt'),
      h('div', 'middle',
        h('p', 'street', view.street),
        h('div', 'board', ...slots),
        h('p', 'pot', '팟 ', h('strong', '', view.pot))),
      h('ul', 'seats', ...view.seats.map((_, i) => seat(view, i)))),
    h('div', 'me',
      h('div', 'mine', cards(view.hole, 'big'), h('p', 'status', view.status)),
      h('div', 'choices', ...view.choices)));
}
