import { Hand, replay, STREETS, MARKS, NEVER, num, actionName, optionName } from './hand.js';
import { explain } from './why.js';
import { Store } from './store.js';
import { cleanName, isRight, allRight, summary } from './player.js';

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

const store = new Store(!bundled);

/** A problem not played yet, or the one played longest ago. */
function nextId() {
  const last = new Map();
  store.hands.forEach((h, i) => { if (!last.has(h.id)) last.set(h.id, i); });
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
const share = (right, all) => (all ? `${Math.round((right / all) * 100)}%` : '없음');
const signed = (x) => (x > 0 ? `+${num(x)}` : num(x)) + 'BB';

function show(...kids) {
  app.replaceChildren(...kids);
  scrollTo(0, 0);
}

const showError = (e) => {
  console.error(e);
  show(h('section', 'page', h('p', '', '문제를 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.'), button('primary', home, '다시 시도')));
};

// --- login ------------------------------------------------------------------------------------

/** Asks for an id. There is no password: an id only keeps players' records apart. */
function login() {
  run += 1;
  const input = h('input');
  Object.assign(input, { id: 'player', name: 'player', maxLength: 20, autocomplete: 'username', autocapitalize: 'none', spellcheck: false });
  const label = h('label', 'label', '아이디');
  label.htmlFor = 'player';
  const message = h('p', 'message');
  message.setAttribute('role', 'status');
  const actions = h('div', 'stack');
  const form = h('form', 'stack', label, input, message, actions);

  const enter = async (name, isNew) => {
    try {
      await store.login(name, isNew);
      home();
    } catch (e) {
      failed(e);
    }
  };
  const failed = (e) => {
    console.error(e);
    ask('서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
  };
  const ask = (text = '') => {
    const start = h('button', 'primary', '들어가기');
    message.textContent = text;
    actions.replaceChildren(start);
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = cleanName(input.value);
    if (!name) return ask('아이디는 글자, 숫자, _, - 로 2자에서 20자까지 쓸 수 있습니다.');
    actions.querySelector('button').disabled = true;
    try {
      if (await store.exists(name)) return await enter(name, false);
    } catch (e) {
      return failed(e);
    }
    // A typing mistake must not quietly start a second record.
    message.textContent = `"${name}": 처음 쓰는 아이디입니다. 새로 만들까요?`;
    actions.replaceChildren(
      button('primary', () => enter(name, true), '새로 만들기'),
      button('plain', () => { ask(); input.focus(); }, '다시 입력'));
  });
  input.addEventListener('input', () => ask());
  ask();
  show(h('section', 'page home',
    h('header', '',
      h('h1', '', '홀덤 GTO 트레이너'),
      h('p', 'lead', '아이디를 넣으면 푼 문제와 정답률이 저장됩니다. 비밀번호는 없습니다.')),
    form,
    h('p', 'note', '이 기기는 아이디를 기억합니다. 다른 기기에서 같은 아이디를 넣으면 기록이 이어집니다. 아이디를 아는 사람은 누구나 그 기록을 볼 수 있습니다.')));
}

// --- home -------------------------------------------------------------------------------------

async function home() {
  if (store.online && !store.name) return login();
  run += 1;
  try {
    if (!index.length) await loadIndex();
  } catch (e) {
    return showError(e);
  }
  const all = summary(store.hands);
  show(h('section', 'page home',
    h('header', '',
      h('h1', '', '홀덤 GTO 트레이너'),
      h('p', 'lead', '프리플랍부터 리버까지 직접 판단하고, 판이 끝나면 결정마다 GTO와 비교합니다.')),
    h('dl', 'facts',
      h('div', '', h('dt', '', '플레이한 판'), h('dd', '', String(all.hands))),
      h('div', '', h('dt', '', '정답률'), h('dd', '', share(all.right, all.decisions)))),
    h('div', 'stack',
      button('primary', () => play(nextId()), '새 판 시작'),
      button('plain', () => records(), store.name ? `${store.name}님의 기록` : '내 기록')),
    h('p', 'note', `문제 ${index.length}개가 들어 있습니다. 토너먼트 방식(빅블라인드 앤티 1BB)이고, 모두 같은 스택으로 시작합니다.`)));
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
      store.add({ id, choices, loss, byStreet, marks: hand.decisions.map((d) => [d.street, d.mark]) });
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
    ? `가장 큰 실수는 ${STREETS[worst.street]}의 ${optionName(worst.options[worst.index], worst)}입니다.`
    : never.length
      ? `큰 손해는 없지만 ${STREETS[never[0].street]}에서 GTO가 하지 않는 선택을 했습니다.`
      : '모든 결정이 GTO에 있는 선택이었습니다.';
  show(h('section', 'page review',
    h('div', 'bar', button('link', fresh ? home : () => records(), fresh ? '처음으로' : '기록'), h('span', '', `${problem.players}명, ${problem.stack}BB`)),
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
    h('div', 'dock', fresh ? button('primary', () => play(nextId()), '다음 판') : button('primary', () => play(problem.id), '이 판 다시 풀기'))));
}

const percent = (f) => (f < NEVER ? '0%' : `${Math.round(f * 100)}%`);

function decision(d) {
  const best = Math.max(...d.options.filter((o) => o.f >= NEVER).map((o) => o.ev));
  const rows = d.options.map((o, i) => {
    const bar = h('span', 'fill');
    bar.style.width = `${Math.round(o.f * 100)}%`;
    return h('tr', i === d.index ? 'chosen' : '',
      h('th', '', optionName(o, d), i === d.index && h('em', '', '내 선택')),
      h('td', 'freq', h('span', 'track', bar), h('span', 'pct', percent(o.f))),
      h('td', `ev${o.f >= NEVER && best - o.ev < 0.005 ? ' top' : ''}`, o.ev.toFixed(2)));
  });
  return h('li', '',
    h('div', 'dhead', h('h2', '', STREETS[d.street]), h('span', `mark ${d.mark}`, MARKS[d.mark]),
      h('span', 'loss', d.loss ? `-${d.loss.toFixed(2)}BB` : '')),
    h('div', 'dsub', d.board.length > 0 && cards(d.board, 'tiny'), h('span', '', `팟 ${bb(d.pot)}`)),
    h('table', '', h('thead', '', h('tr', '', h('th', '', '선택지'), h('th', '', 'GTO 빈도'), h('th', '', 'EV(BB)'))), h('tbody', '', ...rows)),
    h('div', 'why', h('h3', '', '왜 그럴까요?'), ...explain(d).map((line) => h('p', '', line))));
}

// --- the player's own page ---------------------------------------------------------------------

const PAGE = 30;
const day = new Intl.DateTimeFormat('ko', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function records(onlyWrong = false, count = PAGE) {
  run += 1;
  const mine = run;
  const all = summary(store.hands);
  const hands = onlyWrong ? store.hands.filter((x) => !allRight(x)) : store.hands;
  const tab = (text, wrong) => {
    const el = button(`tab${wrong === onlyWrong ? ' on' : ''}`, () => records(wrong), text);
    el.setAttribute('aria-pressed', String(wrong === onlyWrong));
    return el;
  };
  show(h('section', 'page',
    h('div', 'bar', button('link', home, '처음으로'),
      store.online && button('link end', () => { store.logout(); home(); }, '다른 아이디로')),
    h('h1', '', store.name ? `${store.name}님의 기록` : '내 기록'),
    h('dl', 'facts three',
      h('div', '', h('dt', '', '푼 판'), h('dd', '', String(all.hands))),
      h('div', '', h('dt', '', '정답률'), h('dd', '', share(all.right, all.decisions))),
      h('div', '', h('dt', '', '판당 손해'), h('dd', '', all.hands ? bb(all.loss / all.hands) : '없음'))),
    h('div', 'streets', ...all.streets.map((s, i) => {
      const bar = h('span', 'fill');
      bar.style.width = share(s.right, s.decisions || 1);
      return h('div', '', h('span', '', STREETS[i]), h('span', 'track', bar),
        h('span', 'pct', share(s.right, s.decisions)), h('small', '', `${s.decisions}번 중 ${s.right}번`));
    })),
    h('p', 'note', '정답은 "GTO 선택"과 "GTO가 가끔 하는 선택"입니다. 결정마다 한 번씩 셉니다.'),
    h('div', 'tabs', tab('전체', false), tab('틀린 판만', true)),
    hands.length ? h('ul', 'past', ...hands.slice(0, count).map(row)) : h('p', 'note', onlyWrong ? '틀린 판이 없습니다.' : '아직 푼 판이 없습니다.'),
    hands.length > count && button('plain', () => {
      const at = scrollY;
      records(onlyWrong, count + PAGE);
      scrollTo(0, at);
    }, '더 보기')));
  // Hands played on another device appear once the server has answered.
  const before = store.hands.length;
  if (count === PAGE) store.sync().then(() => mine === run && store.hands.length !== before && records(onlyWrong)).catch(() => {});
}

function row(x) {
  const meta = index.find((p) => p.id === x.id);
  const right = x.marks.filter(([, mark]) => isRight(mark)).length;
  const el = button('row', async () => {
    const mine = ++run;
    try {
      const problem = await loadProblem(x.id);
      if (mine === run) review(problem, x.choices, false);
    } catch (e) {
      if (mine === run) showError(e);
    }
  },
  h('span', '', h('b', '', meta ? `${meta.players}명, ${meta.stack}BB` : '지금은 없는 문제'), h('small', '', day.format(x.at))),
  h('span', allRight(x) ? 'clean' : 'lost', allRight(x) ? '모두 정답' : `${x.marks.length}번 중 ${right}번 정답`));
  el.disabled = !meta;
  return h('li', '', el);
}

store.sync().catch(() => {});
home();
