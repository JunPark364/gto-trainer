// The home game: a room where acquaintances play each other, each on their own phone.
// The server deals and keeps the rules; this shows what it sends and passes on what the player does.

import { num, STREETS } from './hand.js';
import { describe } from './why.js';
import { BLIND_HANDS, CHAT_MS, CHIPS, cleanSeatName, MAX_PLAYERS, MIN_PLAYERS, NAME_LENGTH, PHRASES, raiseSizes, STACKS, TIMES } from './rules.js';
import { button, cards, h, seatList, show, tableBoard } from './ui.js';

const PING_MS = 25_000;
const SAID_MS = 4000;

const NAME = 'gto-home-name';
const TOKEN = 'gto-home-token';
const ROOM = 'gto-home-room';
const UNIT = 'gto-home-unit';

const memory = {}; // for when storage is off
function read(key) {
  try {
    return localStorage.getItem(key) ?? memory[key] ?? null;
  } catch {
    return memory[key] ?? null;
  }
}
function write(key, value) {
  memory[key] = value;
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* this visit only */ }
}

/** What makes this device the same player when it comes back. Only the server ever sees it. */
function token() {
  let x = read(TOKEN);
  if (!x) {
    x = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    write(TOKEN, x);
  }
  return x;
}

/** The room in the address: an invitation, or this page loaded again. */
export const invited = () => new URLSearchParams(location.search).get('room')?.match(/^\d{4}$/)?.[0] ?? null;

function address(code) {
  history.replaceState(null, '', code ? `?room=${code}` : location.pathname);
}

const ERRORS = {
  name: `이름은 글자나 숫자로 ${NAME_LENGTH}글자까지 쓸 수 있습니다.`,
  taken: '이 방에 이미 있는 이름입니다. 다른 이름을 써 주세요.',
  full: '정해진 인원이 모두 들어왔습니다.',
  started: '토너먼트가 이미 시작해서 들어갈 수 없습니다.',
  alone: '칠 수 있는 사람이 두 명 이상 있어야 합니다.',
};

const timeName = (s) => (s ? `${s}초` : '없음');
const status = (text = '') => {
  const el = h('p', 'message', text);
  el.setAttribute('role', 'status');
  return el;
};

let current = null; // the room that is open

/** Leaves whatever room is on screen, without giving up the seat. */
function close() {
  current?.stop();
  current = null;
}

// --- before the room --------------------------------------------------------------------------

/** Make a room, or enter one with its number. */
export function homeGame(home) {
  close();
  address(null);
  const last = read(ROOM);
  const input = h('input');
  Object.assign(input, { id: 'code', inputMode: 'numeric', maxLength: 4, placeholder: '방 번호 4자리', autocomplete: 'off' });
  const label = h('label', 'strong', '초대받은 방에 들어가기');
  label.htmlFor = 'code';
  const message = status();
  const enter = h('button', 'primary second', '들어가기');
  const form = h('form', 'stack', label, input, message, enter);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const code = input.value.trim();
    if (/^\d{4}$/.test(code)) enterRoom(home, code);
    else message.textContent = '방 번호는 숫자 4자리입니다.';
  });
  show(h('section', 'page tall',
    h('div', 'bar', button('link', home, '처음으로')),
    h('header', '',
      h('h1', '', '홈게임'),
      h('p', 'lead', '각자 자기 휴대폰으로 같은 방에 들어와 실시간으로 칩니다. 최대 8명이고, 빈자리는 컴퓨터가 채웁니다.')),
    last && button('primary', () => enterRoom(home, last), `방 ${last}로 돌아가기`),
    button(last ? 'plain' : 'primary', () => create(home), '방 만들기'),
    h('hr'),
    form,
    h('p', 'note', '초대 링크를 받았다면 링크를 누르고 이름만 입력하면 됩니다.'),
    h('p', 'note foot', '칩은 놀이용 숫자일 뿐이며, 돈으로 바꿀 수 없습니다.')));
}

const FIRST = { seats: 6, cash: true, stack: 50, time: 30, ante: true };

/** The settings of a room. `done` gets them; `back` leaves things as they were. */
function settingsPage(start, title, action, back, done, people = 1) {
  const pick = { ...start };
  const updates = [];
  const update = () => updates.forEach((f) => f());
  const choice = (key, name, options, note, cls = '') => {
    const tabs = options.map(([value, text]) => {
      const el = button('tab', () => { pick[key] = value; update(); }, text);
      updates.push(() => {
        el.classList.toggle('on', pick[key] === value);
        el.setAttribute('aria-pressed', String(pick[key] === value));
      });
      return el;
    });
    return h('div', 'stack', h('p', 'label', name), h('div', `tabs ${cls}`, ...tabs), note);
  };
  const counts = Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => MIN_PLAYERS + i).filter((n) => n >= people);
  const fill = h('p', 'note');
  updates.push(() => { fill.textContent = `사람이 모자라면 남은 자리에 컴퓨터가 앉습니다.${pick.cash ? ' 나중에 사람이 들어오면 자리를 비켜 줍니다.' : ''}`; });
  const rules = h('ul', 'rules');
  updates.push(() => rules.replaceChildren(...(pick.cash
    ? ['칩을 다 잃으면 리바이할 수 있습니다.', '블라인드는 오르지 않습니다.', '아무 때나 들어오고 나갈 수 있습니다.']
    : ['리바이는 없고, 칩을 다 잃으면 탈락합니다.', '사람이 모두 탈락하면 남은 컴퓨터끼리는 칩 순서로 순위를 정합니다.', `블라인드는 ${BLIND_HANDS}판마다 오릅니다. 100/200, 150/300, 200/400, 300/600 순서`, '마지막까지 남은 사람이 우승합니다.']).map((x) => h('li', '', x))));
  const chips = h('p', 'note');
  updates.push(() => { chips.textContent = `블라인드 100/200으로 시작하면 ${(pick.stack * CHIPS).toLocaleString('en')}칩입니다.`; });
  const time = h('p', 'note');
  updates.push(() => { time.textContent = pick.time ? '시간이 지나면 자동으로 체크하거나 폴드합니다.' : '연결이 끊긴 사람만 30초 뒤에 자동으로 넘어갑니다.'; });
  show(h('section', 'page tall',
    h('div', 'bar', button('link', back, '뒤로')),
    h('h1', '', title),
    choice('seats', '인원수', counts.map((n) => [n, `${n}명`]), fill, 'even'),
    choice('cash', '게임 방식', [[true, '링게임 (캐시)'], [false, '토너먼트']], rules),
    choice('stack', '시작 스택', STACKS.map((n) => [n, `${n}BB`]), chips),
    choice('time', '생각할 시간', TIMES.map((n) => [n, timeName(n)]), time),
    choice('ante', '앤티', [[false, '없음'], [true, '있음']], h('p', 'note', '있음이면 빅블라인드가 매판 1BB를 더 냅니다.')),
    h('div', 'foot', button('primary', () => done(pick), action))));
  update();
}

function create(home, start = FIRST) {
  settingsPage(start, '방 만들기', '다음', () => homeGame(home), (settings) => {
    namePage('이름을 정해 주세요', '방에서 쓸 이름을 입력하면 방이 열립니다.', '방 열기', () => create(home, settings), async (name) => {
      const res = await fetch('/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings, name, token: token() }) });
      if (!res.ok) throw new Error(`server: ${res.status}`);
      enterRoom(home, (await res.json()).code);
    });
  });
}

/** Asks for the name at the table. `done` may return a promise. */
function namePage(title, lead, action, back, done, error = '') {
  const input = h('input', 'name');
  Object.assign(input, { id: 'seat-name', value: read(NAME) ?? '', placeholder: `${NAME_LENGTH}글자까지`, autocomplete: 'off', spellcheck: false });
  const label = h('label', 'strong', '이름');
  label.htmlFor = 'seat-name';
  const count = h('span', 'count');
  const help = status(error);
  const go = h('button', 'primary', action);
  const update = () => {
    const length = [...input.value.normalize('NFC').trim()].length;
    count.textContent = `${length}/${NAME_LENGTH}`;
    count.classList.toggle('lost', length > NAME_LENGTH);
    go.disabled = !cleanSeatName(input.value);
  };
  const hint = () => {
    const wrong = input.value.trim() && !cleanSeatName(input.value);
    help.textContent = wrong ? ERRORS.name : '테이블에서 다른 사람들에게 보이는 이름입니다.';
    help.classList.toggle('lost', Boolean(wrong));
  };
  // The length is checked rather than limited: a limit breaks typing Hangul, which is put together letter by letter.
  input.addEventListener('input', () => { update(); hint(); });
  const form = h('form', 'stack', label, h('div', 'field', input, count), help, go);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = cleanSeatName(input.value);
    if (!name) return;
    write(NAME, name);
    go.disabled = true;
    try {
      await done(name);
    } catch (e) {
      console.error(e);
      help.textContent = '서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
      help.classList.add('lost');
      go.disabled = false;
    }
  });
  update();
  if (error) help.classList.add('lost');
  else hint();
  show(h('section', 'page',
    h('div', 'bar', button('link', back, '뒤로')),
    h('header', '', h('h1', '', title), h('p', 'lead', lead)),
    form));
}

function notice(home, title, text) {
  show(h('section', 'page home',
    h('header', '', h('h1', '', title), h('p', 'lead', text)),
    h('div', 'stack', button('primary', () => homeGame(home), '홈게임으로'), button('plain', () => { address(null); home(); }, '처음으로'))));
}

// --- in the room ------------------------------------------------------------------------------

export function enterRoom(home, code) {
  close();
  address(code);
  show(h('section', 'page home', h('p', 'lead', `방 ${code}에 연결하는 중입니다.`)));
  current = new RoomScreen(home, code);
}

class RoomScreen {
  constructor(home, code) {
    Object.assign(this, { home, code, view: null, page: 'table', tries: 0, picked: [], said: new Map(), chatOpen: false, quietUntil: 0 });
    this.unit = read(UNIT) === 'bb' ? 'bb' : 'chips';
    this.onSight = () => { if (document.visibilityState === 'visible') this.check(); };
    document.addEventListener('visibilitychange', this.onSight);
    addEventListener('online', this.onSight);
    this.ticker = setInterval(() => this.tickClock(), 200);
    this.pinger = setInterval(() => this.check(), PING_MS);
    this.connect();
  }

  stop() {
    this.over = true;
    clearInterval(this.ticker);
    clearInterval(this.pinger);
    clearTimeout(this.retry);
    clearTimeout(this.late);
    document.removeEventListener('visibilitychange', this.onSight);
    removeEventListener('online', this.onSight);
    this.ws?.close();
  }

  connect() {
    clearTimeout(this.retry);
    clearTimeout(this.late);
    const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/api/rooms/${this.code}`);
    this.ws?.close();
    this.ws = ws;
    // A connection that neither opens nor fails is given up.
    this.late = setTimeout(() => this.ws === ws && ws.readyState !== WebSocket.OPEN && this.lost(ws), 8000);
    ws.addEventListener('open', () => {
      if (this.ws === ws) ws.send(JSON.stringify({ t: 'hello', token: token(), ...(this.name && { name: this.name }) }));
    });
    ws.addEventListener('message', (event) => {
      if (this.ws !== ws || this.over) return;
      clearTimeout(this.late);
      if (event.data === 'pong') return;
      this.hear(JSON.parse(event.data));
    });
    ws.addEventListener('close', () => this.lost(ws));
  }

  lost(ws) {
    if (this.over || this.ws !== ws) return;
    this.ws = null;
    clearTimeout(this.late);
    ws.close();
    const wait = Math.min(8000, 500 * 2 ** this.tries);
    this.tries += 1;
    this.retry = setTimeout(() => this.connect(), wait);
    if (this.view) this.draw();
    else if (this.tries > 1) show(h('section', 'page home', h('p', 'lead', '서버에 연결하지 못했습니다. 다시 시도하는 중입니다.'), button('plain', () => homeGame(this.home), '홈게임으로')));
  }

  /** Makes sure the connection still answers; phones drop it silently when they sleep. */
  check() {
    const { ws } = this;
    if (!ws) return this.connect();
    if (ws.readyState !== WebSocket.OPEN) return undefined;
    ws.send('ping');
    clearTimeout(this.late);
    this.late = setTimeout(() => this.lost(ws), 6000);
    return undefined;
  }

  send(message) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  hear(msg) {
    if (msg.t === 'state') {
      const before = this.view;
      this.tries = 0;
      this.name = null;
      this.view = msg;
      this.heard = performance.now();
      write(ROOM, this.code);
      if (!before || before.hands !== msg.hands) this.picked = [];
      if (before && before.phase !== msg.phase) this.page = 'table';
      if (before && (before.hands !== msg.hands || before.phase !== msg.phase)) this.warning = '';
      this.draw();
    } else if (msg.t === 'chat') {
      this.said.set(msg.id, { text: PHRASES[msg.i], until: Date.now() + SAID_MS });
      setTimeout(() => !this.over && this.draw(), SAID_MS + 50);
      this.draw();
    } else if (msg.t === 'who') {
      this.view = null;
      this.screen = null;
      if (msg.started || msg.error === 'full') {
        this.quit();
        notice(this.home, msg.error === 'full' ? '방이 가득 찼습니다' : '이미 시작한 방입니다', ERRORS[msg.error === 'full' ? 'full' : 'started']);
        return;
      }
      namePage(msg.host ? `${msg.host}님의 방` : `방 ${this.code}`, `방 번호 ${this.code}. 이름을 입력하면 들어갑니다.`, '참가하기', () => homeGame(this.home), (name) => {
        this.name = name;
        // Without a connection the name goes out with the next hello.
        this.send({ t: 'hello', token: token(), name });
      }, msg.error ? ERRORS[msg.error] ?? '' : '');
    } else if (msg.t === 'gone') {
      this.quit();
      notice(this.home, '없는 방입니다', `방 번호 ${this.code}를 다시 확인해 주세요. 방은 12시간 동안 아무도 치지 않으면 사라집니다.`);
    } else if (msg.t === 'left') {
      const { view } = this;
      this.quit();
      if (view?.settings.cash && view.phase === 'play') this.lastRanking(view);
      else homeGame(this.home);
    } else if (msg.t === 'error') {
      // Late taps need no words: the new state is on its way.
      this.warning = ERRORS[msg.error] ?? '';
      if (this.view) this.draw();
    }
  }

  quit() {
    if (read(ROOM) === this.code) write(ROOM, null);
    this.stop();
    address(null);
  }

  // --- drawing ---

  /** Chips, or big blinds when the player prefers them. */
  money(x) {
    return this.unit === 'bb' ? `${num(x / this.view.blind)}BB` : Math.round(x).toLocaleString('en');
  }

  draw() {
    const { view, page } = this;
    if (!view) return undefined;
    if (view.phase === 'lobby') return page === 'settings' ? undefined : this.lobby();
    if (view.phase === 'done') return this.ranking();
    if (page === 'ranking') return this.ranking();
    if (page === 'leave') return undefined;
    return this.table();
  }

  /** Puts a screen up, or only the parts of it that changed, so that a tap is never lost. */
  put(kind, cls, parts) {
    if (this.screen?.kind !== kind || !this.screen.el.isConnected) {
      this.screen = { kind, keys: {}, slots: {}, el: h('section', cls) };
      for (const name of Object.keys(parts)) this.screen.el.append(this.screen.slots[name] = h('div', `slot ${name}`));
      show(this.screen.el);
    }
    for (const [name, [key, build]] of Object.entries(parts)) {
      const text = JSON.stringify(key);
      if (this.screen.keys[name] === text) continue;
      this.screen.keys[name] = text;
      this.screen.slots[name].replaceChildren(...[build()].flat().filter(Boolean));
    }
  }

  get offline() {
    return !this.ws;
  }

  async invite(el) {
    const url = `${location.origin}/?room=${this.code}`;
    const text = `홈게임 방 ${this.code}`;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ title: text, text, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      el.textContent = '링크를 복사했습니다';
    } catch (e) {
      if (e.name === 'AbortError') return;
      el.textContent = url.replace('https://', '');
    }
  }

  inviteButton(cls) {
    const el = button(cls, () => this.invite(el), '초대 링크 보내기');
    return el;
  }

  lobby() {
    const { view, code } = this;
    const { settings, players } = view;
    const host = players.find((p) => p.id === view.host);
    const mine = view.host === view.me;
    const facts = () => h('dl', 'facts4', ...[['인원', settings.seats ? `${settings.seats}명` : '8명까지'], ['방식', settings.cash ? '링게임' : '토너먼트'], ['스택', `${settings.stack}BB`], ['시간', timeName(settings.time)], ['앤티', settings.ante ? '있음' : '없음']]
      .map(([a, b]) => h('div', '', h('dt', '', a), h('dd', '', b))));
    const here = players.filter((p) => p.online).length;
    this.put(`lobby ${mine}`, 'page tall lobby', {
      top: [[mine, view.host, settings, this.offline], () => [
        h('div', 'bar', button('link', () => this.confirmLeave(), '방 나가기'),
          mine ? button('link end', () => this.settings(), '설정 바꾸기') : h('span', '', `방 번호 ${code}`)),
        this.offline && h('p', 'lost', '연결이 끊겨 다시 연결하는 중입니다.'),
        mine
          ? h('div', 'panel center', h('h1', 'label', '방 번호'), h('p', 'code', code), this.inviteButton('primary second'))
          : h('header', '', h('h1', '', `${host?.name ?? ''}님의 방`), h('p', 'lead', '방에 들어왔습니다.')),
        mine ? facts() : h('div', 'panel', facts())]],
      people: [[players, view.host, view.bots], () => [
        h('h2', '', `들어온 사람 ${players.length}명`),
        h('ul', 'people', ...players.map((p) => h('li', p.online ? '' : 'off', h('i', 'dot'), h('b', '', p.id === view.me ? `${p.name} (나)` : p.name),
          h('span', p.id === view.host ? 'odd' : '', p.id === view.host ? '방장' : p.online ? '들어옴' : '연결 끊김')))),
        view.bots > 0 && h('p', 'note', `지금 시작하면 빈자리 ${view.bots}개에 컴퓨터가 앉습니다.`)]],
      foot: [[mine, here, view.bots, this.warning], () => (mine
        ? h('div', 'stack', status(this.warning), Object.assign(button('primary', () => this.send({ t: 'start' }), here + view.bots < 2 ? '한 명 더 들어오면 시작' : view.bots ? `${here}명과 컴퓨터 ${view.bots}명으로 시작` : `${here}명으로 시작`), { disabled: here + view.bots < 2 }))
        : h('div', 'stack', h('p', 'panel center strong', '방장이 시작하기를 기다리고 있습니다'), this.inviteButton('plain')))],
    });
  }

  settings() {
    this.page = 'settings';
    const back = () => { this.page = 'table'; this.draw(); };
    settingsPage({ ...FIRST, ...this.view.settings }, '설정 바꾸기', '저장', back, (settings) => { this.send({ t: 'settings', settings }); back(); }, this.view.players.length);
  }

  confirmLeave() {
    const { view } = this;
    this.page = 'leave';
    const back = () => { this.page = 'table'; this.draw(); };
    const text = view.phase === 'lobby' ? '방 번호가 있으면 다시 들어올 수 있습니다.'
      : view.settings.cash ? '지금 판은 폴드하고 나갑니다. 다시 들어오면 남은 칩으로 이어서 칩니다.'
        : '토너먼트에서 나가면 탈락하고 다시 들어올 수 없습니다.';
    show(h('section', 'page home',
      h('header', '', h('h1', '', '방에서 나갈까요?'), h('p', 'lead', text)),
      h('div', 'stack', button('primary', back, '계속 치기'), button('plain', () => { if (!this.send({ t: 'leave' })) homeGame(this.home); }, '나가기'))));
  }

  table() {
    const { view, unit } = this;
    const { players, table, turn } = view;
    const money = (x) => this.money(x);
    const from = Math.max(0, players.findIndex((p) => p.id === view.me));
    const me = players[from];
    const blinds = (x) => `${(x / 2).toLocaleString('en')}/${x.toLocaleString('en')}`;
    const now = Date.now();
    const said = Object.fromEntries([...this.said].filter(([, x]) => x.until > now).map(([id, x]) => [id, x.text]));
    const setUnit = (x) => { this.unit = x; write(UNIT, x); this.draw(); };
    const unitTab = (x, text) => {
      const el = button(unit === x ? 'on' : '', () => setUnit(x), text);
      el.setAttribute('aria-pressed', String(unit === x));
      return el;
    };
    const next = view.next && (view.next.hands === 1 ? '다음 판부터' : `${view.next.hands}판 뒤`);
    this.put('table', 'table live', {
      top: [[view.hands, view.blind, view.settings.ante, view.next, unit, this.offline], () => [
        h('div', 'bar', button('link', () => this.confirmLeave(), '나가기'), h('span', this.offline ? 'lost' : '', this.offline ? '다시 연결하는 중' : `방 ${this.code}, ${view.hands}판째`), button('link end', () => { this.page = 'ranking'; this.draw(); }, '순위')),
        h('div', 'strip',
          h('div', 'big', h('span', '', '블라인드'), h('b', '', blinds(view.blind))),
          h('div', 'big', h('span', '', '앤티'), h('b', '', view.settings.ante ? view.blind.toLocaleString('en') : '없음')),
          next && h('p', 'next', next, h('br'), blinds(view.next.blind)),
          h('div', 'units', unitTab('chips', '칩'), unitTab('bb', 'BB')))]],
      middle: [[players, table, unit, said], () => h('div', 'ring',
        h('div', 'felt'),
        tableBoard({ street: table.over ? (table.showdown ? '쇼다운' : '판 끝') : STREETS[table.street], board: table.board, pot: money(table.pot) }),
        seatList({ hero: from, seats: players.map((p) => this.seat(p, money, said[p.id])) }))],
      chat: [[this.chatOpen], () => this.chat()],
      foot: [[turn, view.hole, table.over, this.picked, view.done, view.waiting, view.enough, view.shown, me.stack, me.resting, me.won, me.net, me.folded, me.dealt, me.place, unit, view.clock && turn && 1, players.filter((p) => p.won).map((p) => p.id), players.find((p) => p.turn)?.name],
        () => this.foot(me, money)],
    });
    this.tickClock();
  }

  seat(p, money, said) {
    const { view } = this;
    const { settings, table } = view;
    const did = { fold: '폴드', check: '체크', call: '콜', limp: '림프', bet: '벳', raise: '레이즈', allin: '올인' }[p.label];
    let note = '';
    if (p.dealt) {
      const amount = p.bet && p.label !== 'fold' && !table.over ? money(p.bet) : '';
      note = p.won ? '승리' : [did, amount].filter(Boolean).join(' ');
      if (table.over && p.cards && !p.won) note = p.folded ? '공개' : describe(p.cards.filter(Boolean), table.board)[0];
    } else if (p.place) note = `${p.place}등`;
    else if (p.stack === 0) note = '칩 없음';
    else note = p.resting ? '쉬는 중' : settings.cash && p.online ? '다음 판부터' : '';
    if (!p.online) note = '연결 끊김';
    return {
      name: p.name, pos: p.pos, chips: money(p.stack), did: note, folded: p.folded || !p.dealt, active: p.turn, won: p.won, dealer: p.button,
      cards: p.id === view.me ? null : p.cards, backs: p.dealt && !p.folded, said,
    };
  }

  chat() {
    const label = () => {
      const left = Math.ceil((this.quietUntil - Date.now()) / 1000);
      return left > 0 ? `${left}초 뒤` : '채팅';
    };
    const toggle = (open) => () => { this.chatOpen = open; this.draw(); };
    if (this.chatOpen) {
      return h('div', 'sheet',
        ...PHRASES.map((text, i) => button('', () => {
          if (Date.now() < this.quietUntil || !this.send({ t: 'chat', i })) return;
          this.quietUntil = Date.now() + CHAT_MS;
          toggle(false)();
        }, text)),
        button('close', toggle(false), '닫기'));
    }
    const el = button('talk', toggle(true), label());
    this.chatButton = () => {
      const text = label();
      if (el.textContent !== text) el.textContent = text;
      el.disabled = text !== '채팅';
    };
    this.chatButton();
    return el;
  }

  foot(me, money) {
    const { view } = this;
    const { table, turn, hole } = view;
    const text = (title, small, cls = '') => h('div', 'say', h('p', `strong ${cls}`, title), small && h('p', 'note', small));
    const wide = (cls, onclick, name) => button(`choice wide ${cls}`, onclick, h('b', '', name));
    const rest = () => (me.place ? null : wide('fold', () => this.send({ t: 'rest', on: !me.resting }), me.resting ? '다시 치기' : '잠시 쉬기'));

    if (turn) {
      return [
        h('div', 'mine', cards(hole, 'big'), h('div', 'say', h('div', 'timer', h('b', '', '내 차례입니다'), h('b', 'odd clock')), view.clock && h('div', 'track', h('i', 'fill')))),
        h('div', 'choices', ...this.options(turn, money))];
    }
    if (!table.over) {
      const actor = view.players.find((p) => p.turn);
      const waiting = actor ? `${actor.name}님 차례` : '';
      const line = !me.dealt ? (me.place ? `${me.place}등으로 탈락했습니다` : me.stack === 0 ? '칩을 모두 잃었습니다' : '다음 판부터 함께합니다') : me.folded ? '폴드했습니다' : waiting;
      return [
        h('div', 'mine', hole && h('span', me.folded ? 'dim' : '', cards(hole, 'big')), text(line, line === waiting ? '' : waiting)),
        !me.dealt && this.rebuy(me, money)];
    }

    // The hand is over.
    const winners = view.players.filter((p) => p.won);
    const best = table.showdown && winners[0]?.cards ? describe(winners[0].cards, table.board)[0] : '';
    const net = me.dealt ? `${me.net > 0 ? '+' : me.net < 0 ? '−' : ''}${money(Math.abs(me.net))}` : '';
    const title = me.won ? (winners.length > 1 ? '나눠 가졌습니다' : '이겼습니다') : `${winners.map((p) => p.name).join(', ')} 승리`;
    const headline = h('p', 'strong', title, net && ' ', net && h('span', me.net > 0 ? 'clean' : me.net < 0 ? 'lost' : '', net));
    const faceUp = me.dealt && table.showdown && !me.folded;
    const canShow = me.dealt && !faceUp && view.shown.length < 2;
    const left = [0, 1].filter((i) => !view.shown.includes(i));
    const picked = this.picked.filter((i) => left.includes(i));
    const small = best ? `이긴 패: ${best}` : (canShow
      ? view.shown.length ? '한 장을 공개했습니다.' : view.done ? '공개하지 않았습니다.' : '공개할 카드를 눌러 고르세요.'
      : view.shown.length ? '모두 공개했습니다.' : '');
    const card = (name, i) => {
      if (!canShow || view.shown.includes(i)) return cards([name], 'big');
      const el = button(`pick ${picked.includes(i) ? 'on' : ''}`, () => {
        this.picked = picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i];
        this.draw();
      }, cards([name], 'big'));
      el.setAttribute('aria-pressed', String(picked.includes(i)));
      el.setAttribute('aria-label', `${name} 공개`);
      return el;
    };
    const reveal = button('choice wide light', () => { this.send({ t: 'show', cards: picked }); this.picked = []; }, h('b', '', picked.length === 2 ? '두 장 공개' : picked.length ? '한 장 공개' : '카드 공개'));
    reveal.disabled = !picked.length;
    const broke = me.stack === 0 && !me.place;
    const pass = (name) => wide('fold', () => { this.picked = []; this.send({ t: 'next' }); }, name);
    const wait = view.waiting.length ? `${view.waiting.join(', ')}님을 기다리는 중입니다`
      : view.enough ? '곧 다음 판이 시작됩니다' : broke ? '리바이하면 다음 판을 시작합니다' : '함께 칠 사람을 기다리는 중입니다';
    return [
      h('div', 'mine', hole && h('span', 'cards', ...hole.map(card)), h('div', 'say', headline, small && h('p', 'note', small))),
      h('div', 'choices',
        ...(view.done ? [picked.length > 0 && reveal, h('p', 'note wait', wait)] : canShow ? [reveal, pass('그냥 넘기기')] : [pass('다음 판으로')]),
        ...(broke ? [this.rebuyButton(money)] : []),
        broke ? null : rest())];
  }

  rebuyButton(money) {
    return button('choice full go', () => this.send({ t: 'rebuy' }), h('b', '', `리바이 ${money(this.view.settings.stack * CHIPS)}`));
  }

  rebuy(me, money) {
    if (me.place || !this.view.settings.cash) return null;
    if (me.stack === 0) return h('div', 'choices', this.rebuyButton(money));
    return me.resting ? h('div', 'choices', button('choice full go', () => this.send({ t: 'rest', on: false }), h('b', '', '다시 치기'))) : null;
  }

  options(turn, money) {
    const make = (cls, title, detail, act, to) => button(`choice ${cls}`, (event) => {
      if (!this.send({ t: 'act', n: turn.n, act, to })) return;
      // One tap is enough; the next state brings new buttons.
      event.currentTarget.closest('.choices').querySelectorAll('button').forEach((b) => { b.disabled = true; });
    }, h('b', '', title), detail && h('small', '', detail));
    const { call, canRaise, most } = turn;
    const me = this.view.players.find((p) => p.id === this.view.me);
    const list = call
      ? [make('wide fold', '폴드', '', 'fold'), make('wide call', turn.limp ? '림프' : call === me.stack ? '올인 콜' : '콜', money(call), 'call')]
      : [make('full check', '체크', '', 'check')];
    if (!canRaise) return list;
    return [...list, ...raiseSizes(turn).map(({ name, to }) => make('raise', name, money(to), 'raise', to)), make('allin', '올인', money(most), 'raise', most)];
  }

  /** Between two states the clock runs on this device. */
  tickClock() {
    this.chatButton?.();
    const { view } = this;
    if (!view?.turn || !view.clock || this.screen?.kind !== 'table') return;
    const left = Math.max(0, view.clock.left - (performance.now() - this.heard));
    const text = this.screen.el.querySelector('.clock');
    const fill = this.screen.el.querySelector('.timer + .track .fill');
    if (!text || !fill) return;
    const seconds = `${Math.ceil(left / 1000)}초`;
    if (text.textContent !== seconds) text.textContent = seconds;
    fill.style.width = `${(100 * left) / view.clock.all}%`;
  }

  // --- ranking ---

  rows(view) {
    const { settings, ranking } = view;
    const inBB = (x) => num(x / CHIPS);
    if (settings.cash) {
      return h('ol', 'ranks', ...ranking.map((p, i) => h('li', '',
        h('b', i ? 'soft' : 'odd', String(i + 1)),
        h('span', 'grow', h('b', '', p.name), h('small', '', `${p.buys > 1 ? `리바이 ${p.buys - 1}번, ` : ''}남은 칩 ${inBB(p.stack)}BB${p.left ? ', 나감' : ''}`)),
        h('b', p.net > 0 ? 'clean' : p.net < 0 ? 'lost' : '', `${p.net > 0 ? '+' : p.net < 0 ? '−' : ''}${inBB(Math.abs(p.net))}BB`))));
    }
    const done = view.phase === 'done';
    return h('ol', 'ranks', ...ranking.filter((p) => !done || p.place !== 1).map((p) => h('li', '',
      h('b', 'place soft', p.place ? `${p.place}등` : '남음'), h('b', 'grow', p.name))));
  }

  ranking() {
    const { view } = this;
    const { settings, ranking, table } = view;
    const done = view.phase === 'done';
    const mine = view.host === view.me;
    const back = () => { this.page = 'table'; this.sure = false; this.draw(); };
    const again = () => {
      if (settings.cash && !this.sure) { this.sure = true; this.draw(); return; }
      this.sure = false;
      this.send({ t: 'again' });
    };
    const head = settings.cash
      ? h('header', '', h('h1', '', '오늘의 순위'), h('p', 'lead', `${view.hands}판, 시작 스택 ${settings.stack}BB. 리바이한 칩까지 빼고 계산한 결과입니다.`))
      : h('h1', '', done ? '토너먼트 결과' : '순위');
    const winners = ranking.filter((p) => p.place === 1).map((p) => p.name).join(', ');
    this.put('ranking', 'page tall', {
      all: [[ranking, view.phase, mine, table?.over, this.sure, this.warning, this.offline], () => [
        h('div', 'bar', done ? button('link', () => this.confirmDone(), '방 나가기') : button('link', back, '테이블로 돌아가기')),
        head,
        done && h('div', 'panel center', h('p', 'odd strong', '우승'), h('p', 'winner', winners)),
        this.rows(view)]],
      foot: [[mine, table?.over, done, this.sure], () => h('div', 'stack',
        mine && (done || table?.over) && button(done ? 'primary' : 'plain', again, this.sure ? '지금까지 기록이 지워집니다. 한 번 더 누르세요' : '같은 사람들과 새로 시작'),
        done && !mine && h('p', 'panel center', '방장이 새로 시작하면 이어서 칠 수 있습니다'),
        done && button('plain', () => this.confirmDone(), '처음으로'),
        !done && button('primary', back, '테이블로'))],
    });
  }

  confirmDone() {
    this.send({ t: 'leave' });
    this.quit();
    this.home();
  }

  /** After leaving a ring game: how it went. */
  lastRanking(view) {
    show(h('section', 'page tall',
      h('div', 'bar'),
      h('header', '', h('h1', '', '오늘의 순위'), h('p', 'lead', `${view.hands}판, 시작 스택 ${view.settings.stack}BB. 리바이한 칩까지 빼고 계산한 결과입니다.`)),
      this.rows(view),
      h('div', 'foot stack', button('primary', () => enterRoom(this.home, this.code), '다시 들어가기'), button('plain', () => homeGame(this.home), '홈게임으로'))));
  }
}
