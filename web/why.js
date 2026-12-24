// Says in words why GTO prefers what it prefers, from the numbers stored with a decision.
// Everything here is a rule: no AI is asked, so it costs nothing and always says the same.

import { optionName } from './hand.js';

const RANKS = '23456789TJQKA';
const rank = (card) => RANKS.indexOf(card[0]);
const label = (r) => (RANKS[r] === 'T' ? '10' : RANKS[r]);

/** Whether these ranks (0 to 12) hold a straight. The ace also counts as the lowest card. */
function hasStraight(ranks) {
  const set = new Set(ranks);
  if (set.has(12)) set.add(-1);
  for (let low = -1; low <= 8; low += 1) if ([0, 1, 2, 3, 4].every((k) => set.has(low + k))) return true;
  return false;
}

/** 8 straight flush, 7 four of a kind, 6 full house, 5 flush, 4 straight, 3 trips, 2 two pair, 1 pair, 0 none. */
function category(cards) {
  const counts = Array(13).fill(0);
  cards.forEach((c) => { counts[rank(c)] += 1; });
  const suited = ['c', 'd', 'h', 's'].map((s) => cards.filter((c) => c[1] === s)).find((c) => c.length >= 5);
  const trips = counts.filter((n) => n >= 3).length;
  const pairs = counts.filter((n) => n >= 2).length;
  if (suited && hasStraight(suited.map(rank))) return 8;
  if (counts.includes(4)) return 7;
  if (trips && pairs > 1) return 6;
  if (suited) return 5;
  if (hasStraight(cards.map(rank))) return 4;
  if (trips) return 3;
  return Math.min(pairs, 2);
}

const BIG = { 8: '스트레이트 플러시', 7: '포카드', 6: '풀하우스', 5: '플러시', 4: '스트레이트' };

/** What the player holds on this board, with any draw: ['탑페어', '플러시 드로우']. */
export function describe(hole, board) {
  const all = [...hole, ...board];
  const made = category(all);
  if (made >= 4) return [category(board) === made ? `보드에 깔린 ${BIG[made]}` : BIG[made]];

  const [a, b] = hole.map(rank).sort((x, y) => y - x);
  const ranks = board.map(rank);
  const onBoard = (r) => ranks.filter((x) => x === r).length;
  const levels = [...new Set(ranks)].sort((x, y) => y - x);
  const hits = [...new Set([a, b])].filter((r) => onBoard(r) > 0);
  let name;
  if (made === 3) name = a === b ? '셋' : hits.some((r) => onBoard(r) === 2) ? '트리플' : '보드에 깔린 트리플';
  else if (hits.length === 2) name = '투페어';
  else if (a === b) name = a > levels[0] ? '오버페어' : a < levels[levels.length - 1] ? '보드보다 낮은 포켓 페어' : '포켓 페어';
  else if (hits.length === 1) name = ['탑페어', '세컨드 페어'][levels.indexOf(hits[0])] ?? '낮은 페어';
  else name = `${label(a)} 하이`;

  const draws = [];
  if (board.length < 5) {
    const four = (s) => all.filter((c) => c[1] === s).length === 4 && hole.some((c) => c[1] === s);
    if (['c', 'd', 'h', 's'].some(four)) draws.push('플러시 드로우');
    const outs = [...RANKS].filter((_, r) => hasStraight([...all.map(rank), r]) && !hasStraight([...ranks, r])).length;
    if (outs) draws.push(outs > 1 ? '양방 스트레이트 드로우' : '거트샷');
  }
  return [name, ...draws];
}

const pct = (x) => `${Math.round(x * 100)}%`;
const ev = (x) => `${(Math.abs(x) < 0.005 ? 0 : x).toFixed(2)}BB`;

/** The equity that a call needs, against the equity the hand has. */
function odds(d, folds) {
  const need = d.toCall / (d.pot + d.toCall);
  const start = `콜하려면 승률이 ${pct(need)}는 되어야 하는데 `;
  if (pct(need) === pct(d.eq)) return `${start}내 승률이 딱 그 정도입니다.`;
  if (d.eq < need) {
    return folds || d.closes
      ? `${start}그보다 낮습니다.`
      : `${start}그보다 조금 낮습니다. 대신 맞았을 때 뒤에서 더 딸 수 있습니다.`;
  }
  return folds
    ? `승률만 보면 콜에 필요한 ${pct(need)}를 넘지만, 뒤에서 더 내야 할 돈까지 따지면 콜은 손해입니다.`
    : `콜하려면 승률이 ${pct(need)}면 되는데 그보다 높습니다.`;
}

/** What a bet or raise runs into. */
function response(o, d) {
  const how = optionName(o, d);
  const who = d.street === 0 ? '모두' : '상대가';
  if (o.eq == null) return `${how}에는 ${who} 거의 항상 폴드합니다.`;
  return `${how}에는 ${who} 폴드할 확률이 ${pct(o.fold)}이고, 폴드하지 않는 핸드를 상대로 내 승률은 ${pct(o.eq)}입니다.`;
}

function betIsBest(o, d) {
  if (o.fold == null) return [];
  const risk = o.to - d.myBet;
  const even = risk / (risk + d.pot);
  const lines = [response(o, d)];
  if (o.eq >= 0.5) lines.push('따라와도 내가 앞서는 경우가 많아, 팟을 키우는 것이 이득입니다.');
  else if (o.fold > even) lines.push(`폴드가 ${pct(even)}만 나와도 본전이라, 폴드시키는 것만으로 이득입니다.`);
  else if (o.eq != null) lines.push('폴드로 얻는 팟과 따라왔을 때 남는 승률을 합치면 이득입니다.');
  return lines;
}

function betIsWorse(o, d) {
  if (o.fold == null) return [];
  const lines = [response(o, d)];
  if (d.eq != null && o.eq != null && o.eq < d.eq - 0.03) lines.push('약한 핸드는 폴드하고 강한 핸드만 남기 때문에 승률이 떨어집니다.');
  return lines;
}

const isBet = (o) => ['bet', 'raise', 'allin'].includes(o.act);

/** Explains one decision (see `Hand.choose`) in a few short sentences. */
export function explain(d) {
  const top = d.options.reduce((a, o) => (o.f > a.f || (o.f === a.f && o.ev > a.ev) ? o : a));
  const chosen = d.options[d.index];
  const others = d.options.filter((o) => o !== top).sort((a, b) => b.ev - a.ev);
  const next = others[0];
  const lines = [];

  // Where the hand stands.
  const against = d.eq == null ? '' : `상대가 가질 만한 핸드들을 상대로 승률은 ${pct(d.eq)}입니다.`;
  if (d.street > 0) lines.push(`내 핸드는 ${describe(d.hole, d.board).join(', ')}입니다.${against && ` ${against}`}`);
  else if (against) lines.push(against);
  const canCall = d.toCall > 0 && !d.limp && d.eq != null && d.options.some((o) => o.act === 'call');

  // Why the favourite is the favourite.
  if (canCall && !isBet(top)) lines.push(odds(d, top.act === 'fold'));
  if (top.act === 'fold' && !canCall && next) lines.push(`들어가는 방법 중 가장 나은 ${optionName(next, d)}도 EV가 ${ev(next.ev)}라서 폴드가 낫습니다.`);
  if (isBet(top)) lines.push(...betIsBest(top, d));
  const bet = others.find(isBet);
  if ((top.act === 'check' || (top.act === 'call' && d.limp)) && bet && bet !== chosen) lines.push(...betIsWorse(bet, d));

  // Why its frequency is what it is.
  if (next) {
    const gap = top.ev - next.ev;
    const small = gap < 0.01 * d.pot;
    // "The next best" only makes sense with several to choose from.
    const than = `${others.length > 1 && next.act !== 'fold' ? '다음으로 좋은 ' : ''}${optionName(next, d)}보다 EV가`;
    const mixed = d.options.filter((o) => o.f >= 0.05);
    if (top.f < 0.95 && mixed.length > 1) {
      lines.push(`${mixed.map((o) => optionName(o, d)).join(', ')}의 EV가 비슷해서 GTO는 한쪽만 고르지 않고 섞습니다.`);
    } else if (small) {
      lines.push(`${than} ${gap < 0.01 ? '아주 조금' : ev(gap)} 높을 뿐입니다. GTO는 조금이라도 나은 쪽에 몰리므로, 빈도 차이는 커도 실제 손해는 작습니다.`);
    } else {
      lines.push(`${than} ${ev(gap)} 높아서, 섞을 이유 없이 거의 항상 ${optionName(top, d)}입니다.`);
    }
  }

  // Why the player's own choice falls short.
  if (chosen !== top && chosen.f < 0.2) {
    const lines2 = isBet(chosen) ? betIsWorse(chosen, d) : [];
    if (chosen.act === 'fold') lines2.push(`폴드하면 0BB로 끝나지만, ${optionName(top, d)}의 EV는 ${ev(top.ev)}입니다.`);
    else if (chosen !== next || lines2.length === 0) lines2.push(`EV는 ${ev(chosen.ev)}로, ${optionName(top, d)}보다 ${ev(Math.max(0, top.ev - chosen.ev))} 낮습니다.`);
    lines.push(`내 선택(${optionName(chosen, d)}): ${lines2.join(' ')}`);
  }
  return lines;
}
