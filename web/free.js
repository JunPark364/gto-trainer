// Free play: a table that keeps going, random hands, opponents with styles of their own, no grading.

import { num, STREETS, actionName } from './hand.js';
import { cardName } from './deck.js';
import { blindLevel, LEVEL_HANDS, Table } from './table.js';
import { decide, drawStyle, drawStyles, STYLES } from './bots.js';
import { describe } from './why.js';
import { bb, button, calm, h, show, signed, tableView } from './ui.js';

const PLAYERS = [3, 6, 8];
const STACKS = [20, 50, 100];
const THINK_MS = calm ? 0 : 650;
const FAST_MS = calm ? 0 : 160; // once the player has folded
const TURN_MS = calm ? 0 : 900;

/** Chips to the first big blind. Every level keeps whole chips, also for the small blind. */
const UNIT = 20;

const level = (game, hands = game.hands) => (game.rising ? blindLevel(hands, game.stack) : 1);
const blind = (game) => UNIT * level(game);
/** The blinds as a tournament shows them: 100/200 at first. */
const blinds = (x) => `${(100 * x).toLocaleString('en')}/${(200 * x).toLocaleString('en')}`;

/** The table as it is between hands is kept on this device, for each id. */
const slot = (name) => `gto-trainer-free${name ? `:${name}` : ''}`;

function load(name) {
  try {
    const x = JSON.parse(localStorage.getItem(slot(name)));
    const ok = PLAYERS.includes(x.seats.length) && STACKS.includes(x.stack) && Number.isInteger(x.button) && x.button >= 0 && x.button < x.seats.length
      && Number.isInteger(x.hands) && Number.isInteger(x.net) && x.seats.every((s, i) => Number.isInteger(s.stack) && s.stack > 0 && (i === 0 || STYLES[s.style]));
    if (!ok) return null;
    if (x.unit !== UNIT) { // from before blinds could rise: 10 chips to a big blind
      x.seats.forEach((s) => { s.stack *= UNIT / 10; });
      x.net *= UNIT / 10;
    }
    return { ...x, unit: UNIT };
  } catch {
    return null;
  }
}

function save(name, game) {
  try {
    localStorage.setItem(slot(name), JSON.stringify(game));
  } catch { /* storage is off: the table lasts for this visit */ }
}

let leave = 0; // changes when the player leaves the table, so its timers stop

/** Asks how many play and with how much, or goes back to the table that was left. */
export function freePlay(home, name) {
  leave += 1;
  const last = load(name);
  const pick = { players: last?.seats.length ?? 6, stack: last?.stack ?? 50, shown: last?.shown ?? true, rising: last?.rising ?? false };
  const choice = (key, title, options) => {
    const tabs = options.map(([value, text]) => {
      const el = button('tab', () => { pick[key] = value; update(); }, text);
      return [value, el];
    });
    const update = () => tabs.forEach(([value, el]) => {
      el.classList.toggle('on', pick[key] === value);
      el.setAttribute('aria-pressed', String(pick[key] === value));
    });
    update();
    return h('div', 'stack', h('p', 'label', title), h('div', 'tabs', ...tabs.map(([, el]) => el)));
  };
  const start = () => {
    const chips = pick.stack * UNIT;
    const styles = drawStyles(pick.players - 1);
    const seats = [{ stack: chips }, ...styles.map((style) => ({ stack: chips, style }))];
    play(home, name, { unit: UNIT, stack: pick.stack, shown: pick.shown, rising: pick.rising, seats, button: Math.floor(Math.random() * pick.players), hands: 0, net: 0 });
  };
  show(h('section', 'page',
    h('div', 'bar', button('link', home, '처음으로')),
    h('header', '',
      h('h1', '', '자유 플레이'),
      h('p', 'lead', '매번 무작위로 카드를 나눕니다. 상대는 저마다 성향이 있고, 상황을 보고 확률로 행동합니다. 채점은 없습니다.')),
    last && h('div', 'stack',
      button('primary', () => play(home, name, last), '이어서 치기'),
      h('p', 'note', `${last.seats.length}명, ${last.hands}판 침${last.rising ? `, 블라인드 ${blinds(level(last))}` : ''}, 지금까지 ${signed(last.net / blind(last))}`)),
    choice('players', '인원', PLAYERS.map((n) => [n, `${n}명`])),
    choice('stack', '시작 스택', STACKS.map((n) => [n, `${n}BB`])),
    h('div', 'stack',
      choice('rising', '블라인드 업', [[false, '끄기'], [true, '켜기']]),
      h('p', 'note', `켜면 ${LEVEL_HANDS}판마다 블라인드가 1.3~1.5배쯤 오릅니다. ${blinds(1)}에서 시작해, 시작 스택이 10BB가 되는 블라인드에서 멈춥니다.`)),
    choice('shown', '상대 성향', [[true, '보이기'], [false, '숨기기']]),
    button(last ? 'plain' : 'primary', start, last ? '새 테이블에 앉기' : '시작'),
    h('dl', 'kinds', ...Object.entries({
      aggressive: '많은 핸드로 레이즈하고 블러프를 자주 합니다. 유리한 보드에서는 맞지 않았어도 벳합니다.',
      tight: '좋은 핸드만 치고, 약하면 잘 물러납니다.',
      caller: '많은 핸드로 따라오고 잘 폴드하지 않습니다. 먼저 벳하는 일은 적습니다.',
      balanced: '치우침 없이 칩니다.',
    }).map(([id, text]) => h('div', '', h('dt', '', h('span', `kind ${id}`, STYLES[id].name)), h('dd', '', text))))));
}

function play(home, name, game) {
  const mine = ++leave;
  const table = new Table(game.seats, game.button, Math.random, blind(game));
  const inBB = (chips) => chips / table.blind;
  let fast = false;
  let revealed = false; // the player asked to see every hand
  let after; // the table for the next hand

  const back = () => { leave += 1; freePlay(home, name); };
  const wait = (ms, next) => setTimeout(() => mine === leave && next(), ms);
  const moveName = (s) => {
    if (s.label === 'limp') return '림프';
    if (s.label === 'allin' && !s.bet) return '올인'; // on an earlier street
    return actionName(s.label, inBB(s.bet));
  };

  const draw = () => {
    const { seats, result } = table;
    const over = Boolean(result);
    show(tableView({
      bar: [button('link', back, '나가기'), h('span', '', `${game.hands + 1}판째, ${game.rising ? `${blinds(level(game))}, ` : ''}${signed(inBB(game.net + (over ? result.net[0] : 0)))}`)],
      seats: seats.map((s, i) => ({
        pos: table.position(i),
        kind: i > 0 && game.shown ? { id: s.style, tag: STYLES[s.style].tag } : null,
        chips: num(inBB(s.stack)),
        did: s.label ? moveName(s) : s.bet ? num(inBB(s.bet)) : '',
        folded: s.folded,
        active: i === table.turn,
        won: over && result.winners.includes(i),
        cards: i > 0 && (revealed || (!s.folded && (table.open || result?.showdown))) ? s.hole.map(cardName) : null,
      })),
      hero: 0,
      dealer: table.button,
      street: STREETS[table.street],
      board: table.board.map(cardName),
      pot: bb(inBB(table.pot)),
      hole: seats[0].hole.map(cardName),
      status: over ? outcome() : table.turn === 0 ? '내 차례입니다' : seats[0].folded ? '폴드했습니다' : '',
      choices: over ? ending() : table.turn === 0 ? options() : seats[0].folded ? [skip()] : [],
    }));
  };

  const outcome = () => {
    const { result, seats, board } = table;
    const net = signed(inBB(result.net[0]));
    const who = result.winners.map((i) => (i === 0 ? '나' : table.position(i))).join(', ');
    const holding = result.showdown ? ` ${describe(seats[result.winners[0]].hole.map(cardName), board.map(cardName))[0]}` : '';
    const up = level(game, game.hands + 1);
    const news = up > level(game) ? `. 다음 판부터 블라인드가 ${blinds(up)}으로 오릅니다.` : '';
    if (result.winners.includes(0)) return `${result.winners.length > 1 ? '나눠 가졌습니다' : '이겼습니다'}${holding && `,${holding}`} (${net})${news}`;
    const refill = seats[0].stack === 0 ? `. 다음 판에 ${num(game.stack / level(game, game.hands + 1))}BB를 다시 받습니다.` : '';
    return `${who} 승리${holding && `,${holding}`} (${net})${(news + refill).replace("..", ".")}`;
  };

  const wide = (cls, onclick, text) => button(`choice wide ${cls}`, onclick, h('b', '', text));
  const skip = () => {
    const el = wide('', () => finish(), '결과 바로 보기');
    // The screen is redrawn so often here that a tap could end on a new button, and be lost.
    el.addEventListener('pointerdown', () => finish());
    return el;
  };
  const ending = () => [
    wide('go', again, '다음 판'),
    !revealed && wide('', () => { revealed = true; draw(); }, '모두의 카드 보기'),
  ].filter(Boolean);

  const options = () => {
    const { call, canRaise, least, most } = table.legal();
    const { pot, high, street, raises } = table;
    const make = (cls, title, detail, act, to) => button(`choice ${cls}`, () => { table.act(act, to); draw(); wait(THINK_MS / 2, next); }, h('b', '', title), detail && h('small', '', detail));
    const list = [];
    if (call) list.push(make('fold', '폴드', '', 'fold'));
    if (!call) list.push(make('check', '체크', '', 'check'));
    else list.push(make('call', street === 0 && raises === 0 ? '림프' : call === table.seats[0].stack ? '올인 콜' : '콜', bb(inBB(call)), 'call'));
    if (!canRaise) return list;
    const round = (x) => Math.max(least, Math.round(x / (table.blind / 2)) * (table.blind / 2));
    // A raise by a share of the pot counts the call first.
    const sizes = high === 0
      ? [0.3, 0.5, 0.7].map((x) => [`벳 ${x * 100}%`, round(pot * x)])
      : street === 0 && raises === 0
        ? [2.5, 3.5].map((x) => ['레이즈', round(high * x)])
        : [0.5, 1].map((x) => ['레이즈', round(high + (pot + call) * x)]);
    const seen = new Set();
    for (const [title, to] of sizes) {
      if (to >= most || seen.has(to)) continue;
      seen.add(to);
      list.push(make(high ? 'raise' : 'bet', title, bb(inBB(to)), 'raise', to));
    }
    list.push(make('allin', '올인', bb(inBB(most)), 'raise', most));
    return list;
  };

  /** Plays the rest at once, when the player is out of the hand. */
  const finish = () => {
    if (table.result) return;
    fast = true;
    while (!table.result) move();
    done();
  };

  const move = () => {
    if (table.turn < 0) return table.proceed();
    const { act, to } = decide(table);
    return table.act(act, to);
  };

  const next = () => {
    if (fast) return;
    if (table.turn === 0) return draw();
    const dealing = table.turn < 0;
    move();
    if (table.result) return done();
    draw();
    if (table.turn === 0) return;
    const quick = table.seats[0].folded && !table.open;
    wait(quick ? FAST_MS : dealing || table.open ? TURN_MS : THINK_MS, next);
  };

  /** Keeps the table for the next hand: chips stay, the button moves, busted seats are filled again. */
  const done = () => {
    draw();
    const { seats, result, size } = table;
    const chips = game.stack * UNIT;
    after = {
      ...game,
      hands: game.hands + 1,
      net: game.net + result.net[0],
      button: (table.button + 1) % size,
      seats: seats.map((s, i) => {
        const gone = s.stack === 0;
        return { stack: gone ? chips : s.stack, ...(i > 0 && { style: gone ? drawStyle() : s.style }) };
      }),
    };
    save(name, after);
  };
  const again = () => play(home, name, after);

  save(name, game);
  table.deal();
  draw();
  if (table.turn !== 0) wait(THINK_MS, next);
}
