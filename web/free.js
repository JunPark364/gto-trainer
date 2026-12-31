// Free play: a tournament at one table with random hands, opponents with styles, and no grading.

import { num, STREETS, actionName } from './hand.js';
import { cardName } from './deck.js';
import { Table } from './table.js';
import { decide, STYLES } from './bots.js';
import { afterHand, alive, level, LEVEL_HANDS, newGame, UNIT } from './tournament.js';
import { describe } from './why.js';
import { bb, button, calm, h, show, signed, tableView } from './ui.js';

const PLAYERS = [3, 6, 8];
const STACKS = [20, 50, 100];
const THINK_MS = calm ? 0 : 650;
const FAST_MS = calm ? 0 : 160; // once the player has folded
const TURN_MS = calm ? 0 : 900;

const blind = (game) => UNIT * level(game);
/** The blinds as a tournament shows them: 100/200 at first. */
const blinds = (x) => `${(100 * x).toLocaleString('en')}/${(200 * x).toLocaleString('en')}`;

/** The tournament as it is between hands is kept on this device, for each id. */
const slot = (name) => `gto-trainer-free${name ? `:${name}` : ''}`;

function load(name) {
  try {
    const x = JSON.parse(localStorage.getItem(slot(name)));
    const ok = PLAYERS.includes(x.seats.length) && STACKS.includes(x.stack) && Number.isInteger(x.button) && x.button >= 0 && x.button < x.seats.length
      && Number.isInteger(x.hands) && x.seats.every((s, i) => Number.isInteger(s.stack) && s.stack >= 0 && (i === 0 || STYLES[s.style]))
      && (x.place || (x.seats[0].stack > 0 && x.seats[x.button].stack > 0 && alive(x).length > 1));
    if (!ok) return null;
    if (x.unit !== UNIT) { // from before blinds could rise: 10 chips to a big blind
      x.seats.forEach((s) => { s.stack *= UNIT / 10; });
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

/** Asks how many play and with how much, or goes back to the tournament that was left. */
export function freePlay(home, name) {
  leave += 1;
  const last = load(name);
  const pick = { players: last?.seats.length ?? 6, stack: last?.stack ?? 50, shown: last?.shown ?? true, rising: last?.rising ?? true };
  const going = last && !last.place;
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
  show(h('section', 'page',
    h('div', 'bar', button('link', home, '처음으로')),
    h('header', '',
      h('h1', '', '자유 플레이'),
      h('p', 'lead', '매번 무작위로 카드를 나눕니다. 상대는 저마다 성향이 있고, 상황을 보고 확률로 행동합니다. 칩을 다 잃으면 탈락하고, 마지막까지 남으면 우승입니다. 채점은 없습니다.')),
    going && h('div', 'stack',
      button('primary', () => play(home, name, last), '이어서 치기'),
      h('p', 'note', `${last.seats.length}명 중 ${alive(last).length}명 남음, ${last.hands}판 침, 블라인드 ${blinds(level(last))}, 내 스택 ${bb(last.seats[0].stack / blind(last))}`)),
    choice('players', '인원', PLAYERS.map((n) => [n, `${n}명`])),
    choice('stack', '시작 스택', STACKS.map((n) => [n, `${n}BB`])),
    h('div', 'stack',
      choice('rising', '블라인드 업', [[false, '끄기'], [true, '켜기']]),
      h('p', 'note', `켜면 ${LEVEL_HANDS}판마다 블라인드가 1.3~1.5배쯤 오릅니다. ${blinds(1)}에서 시작해, 전체 칩이 40BB가 되면 멈춥니다.`)),
    h('div', 'stack',
      choice('shown', '상대 성향', [[true, '보이기'], [false, '숨기기']]),
      h('p', 'note', '치는 중에도 화면 위에서 바꿀 수 있습니다.')),
    button(going ? 'plain' : 'primary', () => play(home, name, newGame(pick)), going ? '새 토너먼트' : '시작'),
    h('dl', 'kinds', ...Object.entries({
      aggressive: '많은 핸드로 레이즈하고 블러프를 자주 합니다. 유리한 보드에서는 맞지 않았어도 벳합니다.',
      tight: '좋은 핸드만 치고, 약하면 잘 물러납니다.',
      caller: '많은 핸드로 따라오고 잘 폴드하지 않습니다. 먼저 벳하는 일은 적습니다.',
      balanced: '치우침 없이 칩니다.',
    }).map(([id, text]) => h('div', '', h('dt', '', h('span', `kind ${id}`, STYLES[id].name)), h('dd', '', text))))));
}

function play(home, name, game) {
  const mine = ++leave;
  const who = alive(game); // seat of the tournament for each seat of the table: 0 is the player in both
  const table = new Table(who.map((i) => game.seats[i]), who.indexOf(game.button), Math.random, blind(game));
  const inBB = (chips) => chips / table.blind;
  let fast = false;
  let revealed = false; // the player asked to see every hand
  let after; // the tournament once this hand is over

  const back = () => { leave += 1; freePlay(home, name); };
  const wait = (ms, next) => setTimeout(() => mine === leave && next(), ms);
  const moveName = (s) => {
    if (s.label === 'limp') return '림프';
    if (s.label === 'allin' && !s.bet) return '올인'; // on an earlier street
    return actionName(s.label, inBB(s.bet));
  };

  // The bar and the choices stay in place while the others act, so that a tap is never lost.
  const info = h('span', 'info');
  const toggle = button('link end', () => {
    game.shown = !game.shown;
    if (after) after.shown = game.shown;
    save(name, after ?? game);
    draw();
  });
  let screen;
  let asked; // what the choices on screen are for

  const draw = () => {
    const { seats, result } = table;
    const over = Boolean(result);
    info.textContent = `${game.hands + 1}판째, ${blinds(level(game))}, ${alive(after ?? game).length}명 남음`;
    toggle.textContent = game.shown ? '성향 숨기기' : '성향 보기';
    const asks = over ? `end ${revealed}` : table.turn === 0 ? `turn ${table.street} ${table.high}` : seats[0].folded ? 'skip' : '';
    const kept = screen?.isConnected && asks === asked;
    const view = {
      bar: screen?.isConnected ? [] : [button('link', back, '나가기'), info, toggle],
      seats: game.seats.map((s, seat) => {
        const i = who.indexOf(seat);
        if (i < 0) return { pos: '탈락', chips: '', did: '', folded: true, gone: true };
        const t = seats[i];
        return {
          pos: table.position(i),
          kind: i > 0 && game.shown ? { id: s.style, tag: STYLES[s.style].tag } : null,
          chips: num(inBB(t.stack)),
          did: t.label ? moveName(t) : t.bet ? num(inBB(t.bet)) : '',
          folded: t.folded,
          active: i === table.turn,
          won: over && result.winners.includes(i),
          cards: i > 0 && (revealed || (!t.folded && (table.open || result?.showdown))) ? t.hole.map(cardName) : null,
        };
      }),
      hero: 0,
      dealer: game.button,
      street: STREETS[table.street],
      board: table.board.map(cardName),
      pot: bb(inBB(table.pot)),
      hole: seats[0].hole.map(cardName),
      status: over ? outcome() : table.turn === 0 ? '내 차례입니다' : seats[0].folded ? '폴드했습니다' : '',
      choices: kept ? [] : over ? ending() : table.turn === 0 ? options() : seats[0].folded ? [skip()] : [],
    };
    const fresh = tableView(view);
    asked = asks;
    if (!screen?.isConnected) {
      screen = fresh;
      return show(screen);
    }
    for (const part of ['.ring', '.mine', ...(kept ? [] : ['.choices'])]) screen.querySelector(part).replaceWith(fresh.querySelector(part));
    return undefined;
  };

  const outcome = () => {
    const { result, seats, board } = table;
    const net = signed(inBB(result.net[0]));
    const winners = result.winners.map((i) => (i === 0 ? '나' : table.position(i))).join(', ');
    const holding = result.showdown ? `, ${describe(seats[result.winners[0]].hole.map(cardName), board.map(cardName))[0]}` : '';
    const mineToo = result.winners.includes(0);
    const lines = [`${mineToo ? (result.winners.length > 1 ? '나눠 가졌습니다' : '이겼습니다') : `${winners} 승리`}${holding} (${net}).`];
    const out = seats.map((_, i) => i).filter((i) => i > 0 && seats[i].stack === 0);
    if (after.place === 1) lines.push(`${game.seats.length}명 중 1등, 우승입니다!`);
    else if (after.place) lines.push(`${game.seats.length}명 중 ${after.place}등으로 탈락했습니다.`);
    else {
      if (out.length) lines.push(`${out.map((i) => table.position(i)).join(', ')} 탈락.`);
      if (level(after) > level(game)) lines.push(`다음 판부터 블라인드가 ${blinds(level(after))}으로 오릅니다.`);
    }
    return lines.join(' ');
  };

  const wide = (cls, onclick, text) => button(`choice wide ${cls}`, onclick, h('b', '', text));
  const skip = () => wide('', () => finish(), '결과 바로 보기');
  const ending = () => [
    after.place ? wide('go', () => play(home, name, newGame({ ...game, players: game.seats.length })), '새 토너먼트') : wide('go', () => play(home, name, after), '다음 판'),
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

  /** Keeps the tournament as the hand leaves it. */
  const done = () => {
    after = afterHand(game, game.seats.map((_, seat) => (who.includes(seat) ? table.seats[who.indexOf(seat)].stack : 0)));
    save(name, after);
    draw();
  };

  save(name, game);
  table.deal();
  draw();
  if (table.turn !== 0) wait(THINK_MS, next);
}
