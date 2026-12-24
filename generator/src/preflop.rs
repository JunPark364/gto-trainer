//! Approximate multi-player preflop solver (discounted CFR over 169 hand classes).
//!
//! Simplifications, all of them visible to the player as "approximate":
//! - At most three players see a flop, and only in a limped or single-raised pot. Once a re-raise
//!   or an all-in has a caller, the others fold or raise. A three-way pot is only estimated.
//! - A player who has not entered yet answers a re-raise with a fold or an all-in only.
//! - Play after the flop is not solved here. A flop pot is shared by equity, tilted towards the
//!   player in position and towards hands that play well (see `flop_share`).
//! - Card removal is applied between pairs of players, not across the whole table.

use crate::cards::{class_info, Matrix, Tables, CLASSES};
use rayon::prelude::*;
use std::collections::HashMap;
use std::sync::Mutex;

pub const MAX_PLAYERS: usize = 8;
pub const ANTE: f32 = 1.0;
type PerPlayer = [[f32; CLASSES]; MAX_PLAYERS];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Act {
    Fold,
    Check,
    Call,
    /// Raise to this many big blinds in total.
    Raise(f32),
    AllIn(f32),
}

pub enum Kind {
    Decision {
        player: usize,
        /// A call was left out here (see the simplifications above).
        no_call: bool,
        actions: Vec<Act>,
        children: Vec<usize>,
    },
    /// Everyone else folded.
    Won { winner: usize },
    /// Three players going to a flop. They are listed in the order they act there.
    ThreeWay { seats: [usize; 3], shares: usize, limper: Option<usize> },
    /// Two players all-in, or two players going to a flop.
    Showdown {
        oop: usize,
        ip: usize,
        flop: bool,
        share: usize,
        /// Whoever limped in first, unless it was a blind.
        limper: Option<usize>,
    },
}

pub struct Node {
    pub kind: Kind,
    /// Chips put in by each player, uncalled chips already returned, without the ante.
    pub paid: [f32; MAX_PLAYERS],
    pub pot: f32,
    /// Only one thread works on a node at a time, so the lock is never waited for.
    learned: Mutex<Learned>,
}

#[derive(Default)]
struct Learned {
    regret: Vec<[f32; CLASSES]>,
    sum: Vec<[f32; CLASSES]>,
    ev: Vec<[f32; CLASSES]>,
}

#[derive(Clone)]
struct State {
    paid: [f32; MAX_PLAYERS],
    folded: [bool; MAX_PLAYERS],
    acted: [bool; MAX_PLAYERS],
    bet: f32,
    raiser: Option<usize>,
    level: usize,
}

pub struct Preflop<'a> {
    pub players: usize,
    pub stack: f32,
    pub nodes: Vec<Node>,
    ante: f32,
    push_fold: bool,
    tables: &'a Tables,
    /// Expected pot share of the out-of-position player, already multiplied by `prob`.
    shares: Vec<Matrix>,
    share_ids: HashMap<(i32, bool), usize>,
}

/// How well a hand turns its equity into chips after the flop, relative to an average hand.
fn playability(class: usize) -> f32 {
    let (hi, lo, suited) = class_info(class);
    if hi == lo {
        return if hi < 8 { 0.06 } else { 0.03 };
    }
    let gap = hi - lo;
    let connected = match gap {
        1 => 0.05,
        2 => 0.03,
        3 => 0.0,
        _ => -0.08,
    };
    // Low offsuit hands rarely improve to something worth a big pot.
    let low = if hi < 9 && gap > 2 { -0.08 } else { 0.0 };
    connected + low + if suited { 0.07 } else { -0.10 }
}

/// Pot share of the out-of-position hand when both see a flop with this stack-to-pot ratio.
fn flop_share(equity: f32, oop: usize, ip: usize, spr: f32, oop_raised: bool) -> f32 {
    // Measured on 14 solved flops (button against big blind, 20 and 40 BB): the player out of
    // position gets about 0.72 times the odds its equity alone would give, at both depths.
    let depth = spr / (spr + 0.5);
    // A raiser out of position keeps more. That factor is set so that calls between the raiser and
    // the blinds come close to published solver figures (see the tests).
    let cost = if oop_raised { 0.12 } else { 0.30 };
    let a = equity * (1.0 - cost * depth) * (1.0 + playability(oop) * depth);
    let b = (1.0 - equity) * (1.0 + playability(ip) * depth);
    a / (a + b)
}

fn times(m: &Matrix, x: &[f32; CLASSES]) -> [f32; CLASSES] {
    let mut out = [0f32; CLASSES];
    for (o, row) in out.iter_mut().zip(m) {
        let mut lanes = [0f32; 8];
        let (r, x8) = (row.chunks_exact(8), x.chunks_exact(8));
        let tail: f32 = r.remainder().iter().zip(x8.remainder()).map(|(a, b)| a * b).sum();
        for (a, b) in r.zip(x8) {
            for i in 0..8 {
                lanes[i] += a[i] * b[i];
            }
        }
        *o = tail + lanes.iter().sum::<f32>();
    }
    out
}

impl<'a> Preflop<'a> {
    /// Seats are in preflop order; the last two are the small and big blind.
    /// `push_fold` leaves only folding, calling an all-in and moving all-in.
    pub fn new(players: usize, stack: f32, ante: f32, push_fold: bool, tables: &'a Tables) -> Self {
        let mut game = Preflop {
            players,
            stack,
            nodes: Vec::new(),
            ante,
            push_fold,
            tables,
            shares: Vec::new(),
            share_ids: HashMap::new(),
        };
        let mut state = State {
            paid: [0.0; MAX_PLAYERS],
            folded: [false; MAX_PLAYERS],
            acted: [false; MAX_PLAYERS],
            bet: 1.0,
            raiser: None,
            level: 0,
        };
        state.paid[players - 2] = 0.5;
        state.paid[players - 1] = 1.0;
        game.build(state, players - 1);
        game
    }

    pub fn tables(&self) -> &Tables {
        self.tables
    }

    /// The big blind also pays the ante, so it can bet that much less.
    pub fn cap(&self, player: usize) -> f32 {
        self.stack - if player == self.players - 1 { self.ante } else { 0.0 }
    }

    fn build(&mut self, s: State, last: usize) -> usize {
        let n = self.players;
        let live: Vec<usize> = (0..n).filter(|&p| !s.folded[p]).collect();
        let to_act = |p: usize| {
            let target = s.bet.min(self.cap(p));
            !s.folded[p] && (!s.acted[p] || s.paid[p] < target) && s.paid[p] < self.cap(p)
        };
        if live.len() == 1 {
            return self.push(Kind::Won { winner: live[0] }, &s);
        }
        let Some(p) = (1..=n).map(|k| (last + k) % n).find(|&p| to_act(p)) else {
            return match live[..] {
                [a, b] => self.showdown(a, b, &s),
                [a, b, c] => self.three_way([a, b, c], &s),
                _ => unreachable!("{} players left", live.len()),
            };
        };

        let cap = self.cap(p);
        // Before a raise the callers are limpers. The big blind has its bet in without calling.
        let callers = live
            .iter()
            .filter(|&&q| Some(q) != s.raiser && q != p && s.acted[q] && s.paid[q] >= s.bet.min(self.cap(q)))
            .count();
        let facing_all_in = s.level > 0 && s.raiser.is_some_and(|r| s.paid[r] >= self.cap(r));
        // Facing a raise and a re-raise with nothing invested yet: fold or all-in only.
        let cold = s.level >= 2 && !s.acted[p] && s.raiser.is_some();
        let no_call = cold || callers >= if s.level >= 2 || facing_all_in { 1 } else { 2 };
        let mut actions = Vec::new();
        if s.paid[p] < s.bet {
            actions.push(Act::Fold);
            if !no_call && (s.level > 0 || !self.push_fold) {
                actions.push(Act::Call);
            }
        } else {
            actions.push(Act::Check);
        }
        if !facing_all_in {
            let in_position = s.raiser.is_some_and(|r| r < p && p < n - 2) || (p >= n - 2 && s.raiser == Some(n - 2));
            let size = match s.level {
                // Against limpers: published charts use about 4.3 BB deep and 3 to 3.5 BB at 25 BB.
                0 if callers > 0 && self.stack > 30.0 => 3.3 + callers as f32 + if p >= n - 2 { 0.5 } else { 0.0 },
                0 if callers > 0 => 2.2 + callers as f32 + if p >= n - 2 { 1.0 } else { 0.0 },
                0 if p >= n - 2 && self.stack > 20.0 => 3.0,
                0 => 2.2,
                1 if in_position => s.bet * (3.0 + callers as f32),
                1 => s.bet * (3.8 + callers as f32),
                2 => s.bet * 2.2,
                _ => f32::MAX,
            };
            let sized = size <= 0.4 * cap && !self.push_fold && !cold;
            if sized {
                actions.push(Act::Raise((size * 10.0).round() / 10.0));
            }
            if s.level > 0 || self.stack <= 20.0 || callers > 0 || !sized {
                actions.push(Act::AllIn(cap));
            }
        }

        let id = self.nodes.len();
        self.nodes.push(self.node(
            Kind::Decision {
                player: p,
                no_call,
                actions: actions.clone(),
                children: Vec::new(),
            },
            &s,
        ));
        let k = actions.len();
        let zeros = || vec![[0.0; CLASSES]; k];
        self.nodes[id].learned = Mutex::new(Learned { regret: zeros(), sum: zeros(), ev: Vec::new() });
        for a in actions {
            let mut t = s.clone();
            t.acted[p] = true;
            match a {
                Act::Fold => t.folded[p] = true,
                Act::Check => {}
                Act::Call => t.paid[p] = s.bet.min(cap),
                Act::Raise(x) | Act::AllIn(x) => {
                    t.paid[p] = x;
                    t.bet = x;
                    t.raiser = Some(p);
                    t.level += 1;
                }
            }
            let child = self.build(t, p);
            if let Kind::Decision { children, .. } = &mut self.nodes[id].kind {
                children.push(child);
            }
        }
        id
    }

    fn node(&self, kind: Kind, s: &State) -> Node {
        Node {
            kind,
            paid: s.paid,
            pot: s.paid.iter().sum::<f32>() + self.ante,
            learned: Mutex::default(),
        }
    }

    fn push(&mut self, kind: Kind, s: &State) -> usize {
        let node = self.node(kind, s);
        self.nodes.push(node);
        self.nodes.len() - 1
    }

    fn showdown(&mut self, a: usize, b: usize, s: &State) -> usize {
        // After the flop the small blind acts first, then the big blind, then the others.
        let order = |p: usize| (p + 2) % self.players;
        let (oop, ip) = if order(a) < order(b) { (a, b) } else { (b, a) };
        let limper = self.limper(s);
        let mut s = s.clone();
        let matched = s.paid[a].min(s.paid[b]);
        s.paid[a] = matched;
        s.paid[b] = matched;
        let pot = s.paid.iter().sum::<f32>() + self.ante;
        let behind = self.cap(a).min(self.cap(b)) - matched;
        let flop = behind > 0.01;
        let spr = if flop { behind / pot } else { 0.0 };
        let share = self.share_id(spr, s.raiser == Some(oop));
        self.push(Kind::Showdown { oop, ip, flop, share, limper }, &s)
    }

    /// Where the shares for this stack-to-pot ratio are: out of position, then in position.
    fn share_id(&mut self, spr: f32, oop_raised: bool) -> usize {
        let key = (spr * 20.0).round() as i32;
        let tables = self.tables;
        let shares = &mut self.shares;
        *self.share_ids.entry((key, oop_raised)).or_insert_with(|| {
            let cell = |h: usize, v: usize| {
                tables.prob[h][v] * flop_share(tables.equity[h][v], h, v, key as f32 / 20.0, oop_raised)
            };
            shares.push((0..CLASSES).map(|h| std::array::from_fn(|v| cell(h, v))).collect());
            // The same shares seen from the player in position.
            let other = |v: usize, h: usize| {
                tables.prob[v][h] * (1.0 - flop_share(tables.equity[h][v], h, v, key as f32 / 20.0, oop_raised))
            };
            shares.push((0..CLASSES).map(|v| std::array::from_fn(|h| other(v, h))).collect());
            shares.len() - 2
        })
    }

    fn limper(&self, s: &State) -> Option<usize> {
        (0..self.players - 2).find(|&p| s.level == 0 && !s.folded[p])
    }

    /// What a player who open-limped keeps of its share of the pot. Pots without a raise look too
    /// good in this model. The factors are set so that, as in published solver charts, limping
    /// first in stays rare up to 30 BB and disappears above that.
    fn kept(&self, p: usize, limper: Option<usize>) -> f32 {
        match limper == Some(p) {
            true if self.stack > 30.0 => 0.8,
            true => 0.9,
            false => 1.0,
        }
    }

    fn three_way(&mut self, live: [usize; 3], s: &State) -> usize {
        let mut seats = live;
        seats.sort_by_key(|&p| (p + 2) % self.players);
        let pot = s.paid.iter().sum::<f32>() + self.ante;
        let behind = seats.iter().map(|&p| self.cap(p) - s.paid[p]).fold(f32::MAX, f32::min);
        let shares = self.share_id(behind / pot, s.raiser == Some(seats[0]));
        let limper = self.limper(s);
        self.push(Kind::ThreeWay { seats, shares, limper }, s)
    }

    fn strategy(node: &Node) -> Vec<[f32; CLASSES]> {
        normalise(&node.learned.lock().unwrap().regret)
    }

    pub fn average(&self, id: usize) -> Vec<[f32; CLASSES]> {
        normalise(&self.nodes[id].learned.lock().unwrap().sum)
    }

    /// EV of each action from here on for one class, after `solve`. Folding is worth 0.
    pub fn ev(&self, id: usize, class: usize) -> Vec<f32> {
        self.nodes[id].learned.lock().unwrap().ev.iter().map(|a| a[class]).collect()
    }

    /// Runs the solver and returns how much, in BB per hand, each player could still gain by
    /// deviating (the largest over all seats).
    pub fn solve(&mut self, iterations: usize) -> f32 {
        let ones = [[1.0; CLASSES]; MAX_PLAYERS];
        for t in 0..iterations {
            self.walk(0, 0, &ones, &ones, &Mode::Train(t as f32));
        }
        self.walk(0, 0, &ones, &ones, &Mode::Finish);
        let on_average = self.walk(0, 0, &ones, &ones, &Mode::Average);
        let mut worst = 0f32;
        for p in 0..self.players {
            let best = self.walk(0, 0, &ones, &ones, &Mode::BestResponse(p));
            let gain: f32 = (0..CLASSES)
                .map(|h| {
                    let (hi, lo, suited) = class_info(h);
                    let combos = if hi == lo { 6.0 } else if suited { 4.0 } else { 12.0 };
                    combos / 1326.0 * (best[p][h] - on_average[p][h])
                })
                .sum();
            worst = worst.max(gain);
        }
        worst
    }

    /// Returns each player's counterfactual value per class. `seen[p][h]` is the chance that
    /// player `p` got here, given that someone else holds class `h`.
    fn walk(&self, id: usize, depth: usize, reach: &PerPlayer, seen: &PerPlayer, mode: &Mode) -> PerPlayer {
        let n = self.players;
        let mut out = [[0f32; CLASSES]; MAX_PLAYERS];
        let others = |skip: &[usize]| {
            let mut w = [1f32; CLASSES];
            for q in (0..n).filter(|q| !skip.contains(q)) {
                for h in 0..CLASSES {
                    w[h] *= seen[q][h];
                }
            }
            w
        };
        let node = &self.nodes[id];
        match &node.kind {
            Kind::Won { winner } => {
                for p in 0..n {
                    let gain = if p == *winner { node.pot } else { 0.0 } - node.paid[p];
                    let w = others(&[p]);
                    out[p] = std::array::from_fn(|h| w[h] * gain);
                }
                out
            }
            Kind::Showdown { oop, ip, share, limper, .. } => {
                for p in 0..n {
                    if p != *oop && p != *ip {
                        let w = others(&[p]);
                        out[p] = std::array::from_fn(|h| -w[h] * node.paid[p]);
                    }
                }
                let w = others(&[*oop, *ip]);
                for (p, q, m) in [(*oop, *ip, *share), (*ip, *oop, *share + 1)] {
                    let won = times(&self.shares[m], &reach[q]);
                    let kept = self.kept(p, *limper);
                    out[p] = std::array::from_fn(|h| w[h] * (node.pot * kept * won[h] - node.paid[p] * seen[q][h]));
                }
                out
            }
            Kind::ThreeWay { seats, shares, limper } => {
                for p in (0..n).filter(|p| !seats.contains(p)) {
                    let w = others(&[p]);
                    out[p] = std::array::from_fn(|h| -w[h] * node.paid[p]);
                }
                for (i, &p) in seats.iter().enumerate() {
                    let w = others(&[p]);
                    let kept = self.kept(p, *limper);
                    // Odds against winning add up over the opponents. Three equal hands get 1/3.
                    let mut against = [0f32; CLASSES];
                    for (j, &q) in seats.iter().enumerate().filter(|(j, _)| *j != i) {
                        let won = times(&self.shares[shares + (i > j) as usize], &reach[q]);
                        for h in 0..CLASSES {
                            against[h] += (seen[q][h] / won[h].max(1e-12) - 1.0).max(0.0);
                        }
                    }
                    out[p] = std::array::from_fn(|h| w[h] * (node.pot * kept / (1.0 + against[h]) - node.paid[p]));
                }
                out
            }
            Kind::Decision { player, children, .. } => {
                let (p, children) = (*player, children.clone());
                let paid = node.paid[p];
                let sigma = match mode {
                    Mode::Train(_) => Self::strategy(node),
                    _ => self.average(id),
                };
                let explore = |a: usize| {
                    let mut r = *reach;
                    let mut c = *seen;
                    for h in 0..CLASSES {
                        r[p][h] *= sigma[a][h];
                    }
                    c[p] = times(&self.tables.prob, &r[p]);
                    self.walk(children[a], depth + 1, &r, &c, mode)
                };
                // Near the root the branches are big enough to share out between threads.
                let results: Vec<PerPlayer> = if depth < 9 {
                    (0..children.len()).into_par_iter().map(explore).collect()
                } else {
                    (0..children.len()).map(explore).collect()
                };
                let mut values = Vec::with_capacity(children.len());
                for v in results {
                    for q in (0..n).filter(|&q| q != p) {
                        for h in 0..CLASSES {
                            out[q][h] += v[q][h];
                        }
                    }
                    values.push(v[p]);
                }
                for h in 0..CLASSES {
                    out[p][h] = match mode {
                        Mode::BestResponse(b) if *b == p => values.iter().map(|v| v[h]).fold(f32::MIN, f32::max),
                        _ => values.iter().zip(&sigma).map(|(v, s)| v[h] * s[h]).sum(),
                    };
                }
                match mode {
                    Mode::Train(t) => {
                        // Discounted CFR with alpha 1.5, beta 0, gamma 2.
                        let up = t.powf(1.5) / (t.powf(1.5) + 1.0);
                        let fade = (t / (t + 1.0)).powi(2);
                        let mut learned = node.learned.lock().unwrap();
                        for a in 0..values.len() {
                            for h in 0..CLASSES {
                                let r = &mut learned.regret[a][h];
                                *r = *r * if *r > 0.0 { up } else { 0.5 } + values[a][h] - out[p][h];
                                // The small constant keeps a sensible answer for hands that
                                // should never have got here.
                                let s = &mut learned.sum[a][h];
                                *s = *s * fade + sigma[a][h] * (reach[p][h] + 0.01);
                            }
                        }
                    }
                    Mode::Finish => {
                        let w = others(&[p]);
                        node.learned.lock().unwrap().ev = values
                            .iter()
                            .map(|v| std::array::from_fn(|h| v[h] / w[h].max(1e-12) + paid))
                            .collect();
                    }
                    _ => {}
                }
                out
            }
        }
    }
}

enum Mode {
    Train(f32),
    Average,
    Finish,
    BestResponse(usize),
}

fn normalise(raw: &[[f32; CLASSES]]) -> Vec<[f32; CLASSES]> {
    let mut out = vec![[0f32; CLASSES]; raw.len()];
    for h in 0..CLASSES {
        let total: f32 = raw.iter().map(|a| a[h].max(0.0)).sum();
        for (o, a) in out.iter_mut().zip(raw) {
            o[h] = if total > 0.0 { a[h].max(0.0) / total } else { 1.0 / raw.len() as f32 };
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cards::class_of;
    use std::path::Path;

    /// Frequency over all 1326 starting hands.
    fn share(s: &[f32; CLASSES]) -> f32 {
        let combos = |h: usize| {
            let (hi, lo, suited) = class_info(h);
            if hi == lo { 6.0 } else if suited { 4.0 } else { 12.0 }
        };
        (0..CLASSES).map(|h| s[h] * combos(h)).sum::<f32>() / 1326.0
    }

    /// Heads-up push/fold at 10 BB without an ante has a published equilibrium:
    /// the small blind moves in with about 58% of hands and the big blind calls with about 37%.
    #[test]
    fn matches_known_push_fold_equilibrium() {
        let tables = Tables::load_or_build(Path::new("equity.bin"), 8000);
        let mut g = Preflop::new(2, 10.0, 0.0, true, &tables);
        assert!(g.solve(600) < 0.002);
        let push = g.average(0);
        let Kind::Decision { children, .. } = &g.nodes[0].kind else { panic!() };
        let call = g.average(children[1]);
        let (push_rate, call_rate) = (share(&push[1]), share(&call[1]));
        assert!((push_rate - 0.583).abs() < 0.015, "{push_rate}");
        assert!((call_rate - 0.374).abs() < 0.015, "{call_rate}");
        assert!(push[1][class_of(48, 49)] > 0.99); // aces
        assert!(push[0][class_of(20, 1)] > 0.99); // 7-2 offsuit
    }

    /// No published chart is matched here, only the shape every one of them has.
    #[test]
    fn later_positions_open_more_hands() {
        let tables = Tables::load_or_build(Path::new("equity.bin"), 8000);
        let mut g = Preflop::new(8, 30.0, ANTE, false, &tables);
        g.solve(100);
        let (mut id, mut opens) = (0, Vec::new());
        while let Kind::Decision { player: 0..=5, children, .. } = &g.nodes[id].kind {
            opens.push(1.0 - share(&g.average(id)[0]));
            id = children[0];
        }
        println!("{opens:.3?}");
        assert!(opens.windows(2).all(|w| w[0] < w[1]), "{opens:?}");
        assert!((0.08..0.25).contains(&opens[0]) && (0.35..0.60).contains(&opens[5]), "{opens:?}");
    }

    /// Published solver figures at 40 BB (Card Player, "Preflop Tournament Basics, Part 2"): early
    /// position opens 18.9%, middle 25.2%, the button 50.9%; against an early open the small blind
    /// calls 12.4%. The big blind calls 53.1% there, but with an unknown ante; here it pays a full
    /// 1 BB and calls more, so that is only printed. Nobody but the small blind limps first in above 30 BB.
    #[test]
    fn is_close_to_published_figures() {
        let tables = Tables::load_or_build(Path::new("equity.bin"), 8000);
        let mut g = Preflop::new(8, 40.0, ANTE, false, &tables);
        g.solve(300);
        let freq = |id: usize| -> Vec<f32> { g.average(id).iter().map(share).collect() };
        let children = |id: usize| match &g.nodes[id].kind {
            Kind::Decision { children, .. } => children.clone(),
            _ => panic!(),
        };
        let mut id = 0;
        for published in [Some(0.189), None, None, Some(0.252), None, Some(0.509)] {
            let f = freq(id);
            println!("fold {:.3} limp {:.3} raise {:.3}", f[0], f[1], f[2]);
            assert!(f[1] < 0.02, "{f:?}");
            assert!(published.is_none_or(|x: f32| (f[2] - x).abs() < 0.06), "{f:?}");
            id = children(id)[0];
        }
        id = children(0)[2]; // the first player opens
        for player in 1..8 {
            let f = freq(id);
            println!("against the open, seat {player}: fold {:.3} call {:.3} raise {:.3}", f[0], f[1], 1.0 - f[0] - f[1]);
            if player == 6 {
                assert!((f[1] - 0.124).abs() < 0.05, "{f:?}");
            }
            id = children(id)[0];
        }
    }
}
