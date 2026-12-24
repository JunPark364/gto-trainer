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

  /** Calling before anyone has raised. */
  get limping() {
    return this.street === 0 && Math.max(...this.bets) <= 1;
  }

  act(seat, act, to) {
    const limp = this.limping;
    if (act === 'fold') this.folded[seat] = true;
    else if (act === 'call') this.put(seat, Math.max(...this.bets));
    else if (act !== 'check') this.put(seat, to);
    this.labels[seat] = actionName(act, to, limp);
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
    const myBet = this.bets[this.hero];
    const call = node.options.find((o) => o.act === 'call');
    this.decisions.push({
      ...grade(node, index),
      street: node.street,
      pot: node.pot,
      eq: node.eq,
      hole: this.problem.cards[this.hero],
      board: [...this.board],
      options: node.options,
      index,
      limp: this.limping,
      myBet,
      toCall: Math.min(Math.max(...this.bets) - myBet, this.stacks[this.hero]),
      closes: call?.next.how === 'showdown', // nothing is left to bet after a call
    });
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

/** Below this the solver practically never does it, and the screen shows 0%. */
export const NEVER = 0.01;

/**
 * Compares a choice with GTO. Only something the solver really does counts as GTO: an option it
 * never takes is marked as such even when its EV is just as good. Preflop EVs are approximate, so
 * the limits are wider there.
 */
export function grade(node, index) {
  const best = Math.max(...node.options.map((o) => o.ev));
  const chosen = node.options[index];
  const loss = Math.max(0, best - chosen.ev);
  const share = loss / node.pot;
  const [close, small] = node.street === 0 ? [0.05, 0.2] : [0.01, 0.05];
  let mark;
  if (chosen.f >= 0.2) mark = 'best';
  else if (share < close) mark = chosen.f >= NEVER ? 'mixed' : 'never';
  else mark = share <= small ? 'small' : 'big';
  return { loss: mark === 'best' || mark === 'mixed' ? 0 : loss, mark };
}

export const MARKS = { best: 'GTO 선택', mixed: 'GTO가 가끔 하는 선택', never: 'GTO 0%', small: '작은 실수', big: '큰 실수' };

/** An option as the review shows it. `d` is a decision. */
export const optionName = (o, d) => (o.act === 'bet' ? `벳 ${Math.round((o.to / d.pot) * 100)}%` : actionName(o.act, o.to, d.limp));

export const num = (x) => String(Math.round(x * 10) / 10);

export function actionName(act, to, limp = false) {
  switch (act) {
    case 'fold': return '폴드';
    case 'check': return '체크';
    case 'call': return limp ? '림프' : '콜';
    case 'bet': return `벳 ${num(to)}`;
    case 'raise': return `레이즈 ${num(to)}`;
    default: return `올인 ${num(to)}`;
  }
}
