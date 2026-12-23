// Plays one pre-solved problem. The problem file holds every line the player can choose;
// this keeps the table (stacks, bets, pot, board) in step with the line being played.

export const STREETS = ['프리플랍', '플랍', '턴', '리버'];

export class Hand {
  constructor(problem) {
    this.problem = problem;
    const n = problem.players;
    this.hero = problem.hero;
    this.stacks = Array(n).fill(problem.stack);
    this.bets = Array(n).fill(0); // this street
    this.folded = Array(n).fill(false);
    this.labels = Array(n).fill('');
    this.dead = 1; // chips already in the middle: the big blind's ante
    this.board = [];
    this.street = 0;
    this.decisions = [];
    this.node = problem.tree;
    this.stacks[n - 1] -= 1;
    this.put(n - 2, 0.5);
    this.put(n - 1, 1);
  }

  get pot() {
    return this.dead + this.bets.reduce((a, b) => a + b, 0);
  }

  /** Raises a seat's bet on this street to `to`. */
  put(seat, to) {
    const add = Math.min(to - this.bets[seat], this.stacks[seat]);
    this.bets[seat] += add;
    this.stacks[seat] -= add;
  }

  act(seat, act, to) {
    if (act === 'fold') this.folded[seat] = true;
    else if (act === 'call') this.put(seat, Math.max(...this.bets));
    else if (act !== 'check') this.put(seat, to);
    this.labels[seat] = actionName(act, to);
  }

  /** Runs one step that needs no choice. Returns false when the player must act or it is over. */
  step() {
    const node = this.node;
    if (node.t === 'act') {
      this.act(node.seat, node.act, node.to);
    } else if (node.t === 'deal') {
      this.dead = this.pot;
      this.bets.fill(0);
      this.labels = this.labels.map((l, i) => (this.folded[i] ? l : ''));
      this.board.push(...node.cards);
      this.street += 1;
    } else {
      return false;
    }
    this.node = node.next;
    return true;
  }

  choose(index) {
    const node = this.node;
    this.decisions.push({ ...grade(node, index), street: node.street, pot: node.pot, board: [...this.board], options: node.options, index });
    const option = node.options[index];
    this.act(this.hero, option.act, option.to);
    this.node = option.next;
  }

  get over() {
    return this.node.t === 'end';
  }
}

/** Replays a finished hand from the choices that were made. */
export function replay(problem, choices) {
  const hand = new Hand(problem);
  for (const c of choices) {
    while (hand.step());
    hand.choose(c);
  }
  while (hand.step());
  return hand;
}

/** Compares a choice with the best one. Preflop EVs are approximate, so small gaps don't count. */
export function grade(node, index) {
  const best = Math.max(...node.options.map((o) => o.ev));
  const chosen = node.options[index];
  const loss = Math.max(0, best - chosen.ev);
  const share = loss / node.pot;
  const preflop = node.street === 0;
  let mark;
  if (share < 0.01 || chosen.f >= 0.2) mark = 'best';
  else if (preflop && share < 0.05) mark = 'close';
  else if (share <= (preflop ? 0.2 : 0.05)) mark = 'small';
  else mark = 'big';
  return { loss: mark === 'best' || mark === 'close' ? 0 : loss, mark };
}

export const MARKS = { best: '최선', close: '비슷함', small: '작은 실수', big: '큰 실수' };

export const num = (x) => String(Math.round(x * 10) / 10);

export function actionName(act, to) {
  switch (act) {
    case 'fold': return '폴드';
    case 'check': return '체크';
    case 'call': return '콜';
    case 'bet': return `벳 ${num(to)}`;
    case 'raise': return `레이즈 ${num(to)}`;
    default: return `올인 ${num(to)}`;
  }
}
