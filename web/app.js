import { Hand, replay, STREETS, MARKS, NEVER, num, actionName } from './hand.js';

const app = document.getElementById('app');
const SUITS = { c: '♣', d: '♦', h: '♥', s: '♠' };
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STEP_MS = calm ? 0 : 420;
const DEAL_MS = calm ? 0 : 700;

// --- data -------------------------------------------------------------------------------------

const bundled = window.GTO_PROBLEMS; // set only in the single-file build
const cache = new Map();
let index = [];

async function getJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

async function loadIndex() {
  index = bundled ? bundled.index : await getJson('data/index.json');
}

async function loadProblem(id) {
  if (bundled) return bundled.problems[id];
  if (!cache.has(id)) cache.set(id, await getJson(`data/${id}.json`));
  return cache.get(id);
}

// Past hands, newest first: { id, choices, loss, byStreet }.
const KEY = 'gto-trainer-history';
let history = [];
try {
  history = JSON.parse(localStorage.getItem(KEY)) ?? [];
} catch { /* storage is off: keep the history for this visit only */ }

function remember(entry) {
  history = [entry, ...history].slice(0, 500);
  try {
    localStorage.setItem(KEY, JSON.stringify(history));
  } catch { /* as above */ }
}

/** A problem not played yet, or the one played longest ago. */
function nextId() {
  const last = new Map();
  history.forEach((h, i) => { if (!last.has(h.id)) last.set(h.id, i); });
  const fresh = index.filter((p) => !last.has(p.id));
  if (fresh.length) return fresh[Math.floor(Math.random() * fresh.length)].id;
  return index.map((p) => p.id).sort((a, b) => last.get(b) - last.get(a))[0];
}

// --- small pieces -----------------------------------------------------------------------------

const h = (tag, cls, ...kids) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...kids.filter((k) => k != null && k !== false));
  return el;
};

const button = (cls, onclick, ...kids) => {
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

const cards = (names, size) => h('span', 'cards', ...names.map((c) => card(c, size)));
const bb = (x) => `${num(x)}BB`;
const signed = (x) => (x > 0 ? `+${num(x)}` : num(x)) + 'BB';

function show(...kids) {
  app.replaceChildren(...kids);
  scrollTo(0, 0);
}

const showError = (e) => {
  console.error(e);
  show(h('section', 'page', h('p', '', '문제를 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.'), button('primary', home, '다시 시도')));
};

// --- home -------------------------------------------------------------------------------------

async function home() {
  run += 1;
  try {
    if (!index.length) await loadIndex();
  } catch (e) {
    return showError(e);
  }
  const played = history.length;
  const total = history.reduce((a, x) => a + x.loss, 0);
  show(h('section', 'page home',
    h('header', '',
      h('h1', '', '홀덤 GTO 트레이너'),
      h('p', 'lead', '프리플랍부터 리버까지 직접 판단하고, 판이 끝나면 결정마다 GTO와 비교합니다.')),
    h('dl', 'facts',
      h('div', '', h('dt', '', '플레이한 판'), h('dd', '', String(played))),
      h('div', '', h('dt', '', '판당 잃은 EV'), h('dd', '', played ? bb(total / played) : '없음'))),
    h('div', 'stack',
      button('primary', () => play(nextId()), '새 판 시작'),
      played > 0 && button('plain', records, '지난 판 보기')),
    h('p', 'note', `지금은 시험용 문제 ${index.length}개가 들어 있습니다. 토너먼트 방식(빅블라인드 앤티 1BB)이고, 모두 같은 스택으로 시작합니다.`)));
}

// --- play -------------------------------------------------------------------------------------

let run = 0; // changes when the player leaves a hand, so its timers stop

async function play(id) {
  const mine = ++run;
  let problem;
  try {
    problem = await loadProblem(id);
  } catch (e) {
    return showError(e);
  }
  if (mine !== run) return;
  const hand = new Hand(problem);
  const choices = [];

  const advance = () => {
    if (mine !== run) return;
    const dealing = hand.node.t === 'deal';
    if (hand.step()) {
      draw(hand);
      setTimeout(advance, dealing ? DEAL_MS : STEP_MS);
    } else if (hand.over) {
      const byStreet = [0, 0, 0, 0];
      hand.decisions.forEach((d) => { byStreet[d.street] += d.loss; });
      const loss = byStreet.reduce((a, b) => a + b, 0);
      const never = hand.decisions.filter((d) => d.mark === 'never').length;
      remember({ id, choices, loss, never, byStreet, stack: problem.stack });
      draw(hand);
      setTimeout(() => mine === run && review(problem, choices, true), hand.decisions.length && !calm ? (hand.node.how === 'stop' ? 1800 : 900) : 0);
    } else {
      draw(hand, (i) => {
        choices.push(i);
        hand.choose(i);
        draw(hand);
        setTimeout(advance, STEP_MS);
      });
    }
  };
  draw(hand);
  setTimeout(advance, DEAL_MS);
}

/** One seat at the round table. The player is at the bottom and the others follow clockwise. */
function seat(hand, i, active) {
  const { problem, hero, node } = hand;
  const n = problem.players;
  const angle = Math.PI / 2 + ((i - hero + n) % n) * ((2 * Math.PI) / n);
  const shown = hand.over && node.how === 'showdown' && node.seat === i;
  const state = [i === hero && 'hero', hand.folded[i] && 'out', active && 'active'].filter(Boolean).join(' ');
  const el = h('li', `seat ${state}`,
    i !== hero && !hand.folded[i] && !shown && h('span', 'backs', h('i'), h('i')),
    h('span', 'pos', i === hero ? `나 ${problem.seats[i]}` : problem.seats[i]),
    shown ? cards(problem.cards[i], 'tiny') : h('span', 'chips', num(hand.stacks[i])),
    h('span', 'did', hand.labels[i] || (hand.bets[i] ? num(hand.bets[i]) : '')),
    i === n - 3 && h('span', 'dealer', 'D'));
  el.style.left = `${50 + 41 * Math.cos(angle)}%`;
  el.style.top = `${50 + 41 * Math.sin(angle)}%`;
  return el;
}

function draw(hand, onChoose) {
  const { problem, hero, node } = hand;
  const slots = [...hand.board.map((c) => card(c, 'mid')), ...Array(5 - hand.board.length).fill(0).map(() => h('span', 'card mid empty'))];
  const turn = onChoose ? hero : node.t === 'act' ? node.seat : -1;
  const status = hand.over ? result(hand) : onChoose ? '내 차례입니다' : '';
  show(h('section', 'table',
    h('div', 'bar', button('link', home, '나가기'), h('span', '', `${problem.players}명, ${problem.stack}BB`)),
    h('div', 'ring',
      h('div', 'felt'),
      h('div', 'middle',
        h('p', 'street', STREETS[hand.street]),
        h('div', 'board', ...slots),
        h('p', 'pot', '팟 ', h('strong', '', bb(hand.pot)))),
      h('ul', 'seats', ...problem.seats.map((_, i) => seat(hand, i, i === turn)))),
    h('div', 'me',
      h('div', 'mine', cards(problem.cards[hero], 'big'), h('p', 'status', status)),
      h('div', 'choices', ...(onChoose ? optionButtons(hand, onChoose) : [])))));
}

function optionButtons(hand, onChoose) {
  const { options, pot } = hand.node;
  return options.map((o, i) => {
    const [main, sub] = optionText(o, pot, hand);
    return button(`choice ${o.act}`, () => onChoose(i), h('b', '', main), sub && h('small', '', sub));
  });
}

function optionText(o, pot, hand) {
  if (o.act === 'call') return [hand.limping ? '림프' : '콜', bb(Math.min(Math.max(...hand.bets) - hand.bets[hand.hero], hand.stacks[hand.hero]))];
  if (o.act === 'bet') return [`벳 ${Math.round((o.to / pot) * 100)}%`, bb(o.to)];
  if (o.act === 'raise') return ['레이즈', bb(o.to)];
  if (o.act === 'allin') return ['올인', bb(o.to)];
  return [actionName(o.act), ''];
}

const STOPS = {
  three_way: '세 명이 플랍에 가서 여기서 끝냅니다. 플랍 이후는 1대1만 연습할 수 있습니다.',
  off_line: 'GTO가 거의 하지 않는 선택이라 플랍 이후 없이 여기서 끝냅니다.',
  preflop_only: '프리플랍 연습 문제라 여기서 끝냅니다.',
};

function result(hand) {
  const { how, win, net, why } = hand.node;
  if (how === 'stop') return STOPS[why];
  const by = how === 'fold' ? '' : '쇼다운에서 ';
  const text = win === 'hero' ? '이겼습니다' : win === 'split' ? '비겼습니다' : how === 'fold' ? '폴드했습니다' : '졌습니다';
  return `${by}${text} (${signed(net)})`;
}

// --- review -----------------------------------------------------------------------------------

function review(problem, choices, fresh) {
  const hand = replay(problem, choices);
  const total = hand.decisions.reduce((a, d) => a + d.loss, 0);
  const mistakes = hand.decisions.filter((d) => d.mark === 'small' || d.mark === 'big');
  const worst = mistakes.reduce((a, d) => (d.loss > (a?.loss ?? 0) ? d : a), null);
  const never = hand.decisions.filter((d) => d.mark === 'never');
  const end = hand.node;
  const verdict = worst
    ? `가장 큰 실수는 ${STREETS[worst.street]}의 ${name(worst.options[worst.index], worst)}입니다.`
    : never.length
      ? `큰 손해는 없지만 ${STREETS[never[0].street]}에서 GTO가 하지 않는 선택을 했습니다.`
      : '모든 결정이 GTO에 있는 선택이었습니다.';
  show(h('section', 'page review',
    h('div', 'bar', button('link', fresh ? home : records, fresh ? '처음으로' : '지난 판'), h('span', '', `${problem.players}명, ${problem.stack}BB`)),
    h('header', '',
      h('p', 'label', '잃은 EV'),
      h('p', `total ${worst ? 'lost' : never.length ? 'odd' : 'clean'}`, bb(total)),
      h('p', 'lead', verdict)),
    h('div', 'recap',
      h('div', '', h('span', 'pos', problem.seats[problem.hero]), cards(problem.cards[problem.hero])),
      hand.board.length > 0 && h('div', '', h('span', 'pos', '보드'), cards(hand.board)),
      end.how === 'showdown' && h('div', '', h('span', 'pos', problem.seats[end.seat]), cards(problem.cards[end.seat])),
      h('p', '', result(hand))),
    h('ol', 'decisions', ...hand.decisions.map(decision)),
    h('p', 'note', 'EV는 그 시점부터의 기대값이며 폴드가 0입니다. "GTO 0%"는 EV 차이가 작아도 GTO가 하지 않는 선택이라는 뜻입니다. 프리플랍은 근사치라서 작은 차이는 실수로 세지 않습니다.'),
    h('div', 'dock', button('primary', () => play(nextId()), '다음 판'))));
}

const name = (o, d) => (o.act === 'bet' ? `벳 ${Math.round((o.to / d.pot) * 100)}%` : actionName(o.act, o.to, d.limp));
const percent = (f) => (f < NEVER ? '0%' : `${Math.round(f * 100)}%`);

function decision(d) {
  const best = Math.max(...d.options.filter((o) => o.f >= NEVER).map((o) => o.ev));
  const rows = d.options.map((o, i) => {
    const bar = h('span', 'fill');
    bar.style.width = `${Math.round(o.f * 100)}%`;
    return h('tr', i === d.index ? 'chosen' : '',
      h('th', '', name(o, d), i === d.index && h('em', '', '내 선택')),
      h('td', 'freq', h('span', 'track', bar), h('span', 'pct', percent(o.f))),
      h('td', `ev${o.f >= NEVER && best - o.ev < 0.005 ? ' top' : ''}`, o.ev.toFixed(2)));
  });
  return h('li', '',
    h('div', 'dhead', h('h2', '', STREETS[d.street]), h('span', `mark ${d.mark}`, MARKS[d.mark]),
      h('span', 'loss', d.loss ? `-${d.loss.toFixed(2)}BB` : '')),
    h('div', 'dsub', d.board.length > 0 && cards(d.board, 'tiny'), h('span', '', `팟 ${bb(d.pot)}`)),
    h('table', '', h('thead', '', h('tr', '', h('th', '', '선택지'), h('th', '', 'GTO 빈도'), h('th', '', 'EV(BB)'))), h('tbody', '', ...rows)));
}

// --- past hands -------------------------------------------------------------------------------

function records() {
  run += 1;
  const sums = [0, 0, 0, 0];
  history.forEach((x) => x.byStreet.forEach((v, i) => { sums[i] += v; }));
  const top = Math.max(...sums, 0.01);
  show(h('section', 'page',
    h('div', 'bar', button('link', home, '처음으로'), h('span', '', `${history.length}판`)),
    h('h1', '', '지난 판'),
    h('div', 'streets', ...sums.map((v, i) => {
      const bar = h('span', 'fill');
      bar.style.width = `${(v / top) * 100}%`;
      return h('div', '', h('span', '', STREETS[i]), h('span', 'track', bar), h('span', 'pct', bb(v)));
    })),
    h('p', 'note', '단계별로 잃은 EV의 합계입니다.'),
    h('ul', 'past', ...history.map((x) => {
      const meta = index.find((p) => p.id === x.id);
      if (!meta) return null;
      return h('li', '', button('row', async () => {
        try {
          review(await loadProblem(x.id), x.choices, false);
        } catch (e) {
          showError(e);
        }
      }, h('span', '', `${meta.players}명, ${meta.stack}BB`), h('span', x.loss >= 0.05 ? 'lost' : x.never ? 'odd' : 'clean', x.loss >= 0.05 ? `-${bb(x.loss)}` : x.never ? 'GTO 0% 선택' : '실수 없음')));
    }))));
}

home();
