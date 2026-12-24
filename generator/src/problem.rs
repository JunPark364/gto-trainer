//! Turns one random deal into a problem file: every line the player can choose, with the
//! solver's frequency and EV for each choice. Opponents' actions are drawn in advance.

use crate::cards::{card_name, class_of, evaluate, Rng, CLASSES};
use crate::postflop::{self, Spot, UNIT};
use crate::preflop::{Act, Kind, Preflop};
use postflop_solver::{Action, PostFlopGame, Range};
use serde_json::{json, Value};
use std::collections::HashMap;

/// Smallest frequency given to the player's own hand, so that a mistake can still be followed up.
const TRACE: f32 = 1e-3;

pub struct Deal {
    pub seed: u64,
    pub hero: usize,
    pub holes: Vec<(u8, u8)>,
    pub board: Vec<u8>,
}

impl Deal {
    pub fn random(seed: u64, players: usize) -> Deal {
        let mut rng = Rng::new(seed);
        let cards = rng.deal(players * 2 + 5);
        let (holes, board) = cards.split_at(players * 2);
        Deal {
            seed,
            hero: rng.below(players),
            holes: holes.chunks(2).map(|h| (h[0].max(h[1]), h[0].min(h[1]))).collect(),
            board: board.to_vec(),
        }
    }
}

/// What has happened before the player's first decision.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Situation {
    /// Nobody has entered the pot.
    FirstIn,
    /// Limpers only.
    Limped,
    /// One raise, no caller, and the player is not the big blind.
    Raised,
    /// One raise, no caller, and the player is the big blind.
    BigBlind,
    /// One raise and at least one caller.
    RaisedAndCalled,
}

impl Situation {
    pub fn name(self) -> &'static str {
        match self {
            Situation::FirstIn => "first_in",
            Situation::Limped => "limped",
            Situation::Raised => "raised",
            Situation::BigBlind => "big_blind",
            Situation::RaisedAndCalled => "raised_and_called",
        }
    }
}

/// What the player can run into preflop, before any flop is solved.
pub struct Outlook {
    pub situation: Situation,
    pub flops: Vec<usize>,
    /// The solver's own favourite line for this hand gets to a flop.
    pub main_line_sees_flop: bool,
    /// EV gap between the two best first choices, in BB.
    pub gap: f32,
    /// Folding at once is what the solver does most with this hand.
    pub best_is_fold: bool,
}

pub struct Builder<'a> {
    table: &'a Preflop<'a>,
    deal: Deal,
    /// Stop when the flop comes: the problem is about the preflop decisions only.
    preflop_only: bool,
    /// Accuracy and cost of every postflop solve.
    pub solves: Vec<Value>,
    flops: HashMap<usize, Value>,
}

/// A pot between the player and one opponent.
struct Pot {
    /// Solver seat of the player: 0 is out of position.
    hero_side: usize,
    villain_seat: usize,
    /// What each of them has put in before the flop, in BB.
    paid: f32,
    start_pot: i32,
    stack: i32,
}

/// A turn that still has to be solved, and where its result belongs.
struct Pending {
    path: String,
    /// Chips each player has put in after the flop.
    added: i32,
    ranges: [Range; 2],
}

pub fn seat_names(players: usize) -> &'static [&'static str] {
    &["UTG", "UTG+1", "LJ", "HJ", "CO", "BTN", "SB", "BB"][8 - players..]
}

fn bb(chips: i32) -> f32 {
    chips as f32 / UNIT
}

fn round(x: f32, digits: i32) -> f64 {
    let k = 10f64.powi(digits);
    (x as f64 * k).round() / k + 0.0
}

fn preflop_action(a: Act) -> (&'static str, f32) {
    match a {
        Act::Fold => ("fold", 0.0),
        Act::Check => ("check", 0.0),
        Act::Call => ("call", 0.0),
        Act::Raise(x) => ("raise", x),
        Act::AllIn(x) => ("allin", x),
    }
}

fn postflop_action(a: Action) -> (&'static str, f32) {
    match a {
        Action::Fold => ("fold", 0.0),
        Action::Check => ("check", 0.0),
        Action::Call => ("call", 0.0),
        Action::Bet(x) => ("bet", bb(x)),
        Action::Raise(x) => ("raise", bb(x)),
        Action::AllIn(x) => ("allin", bb(x)),
        Action::None | Action::Chance(_) => unreachable!(),
    }
}

fn end(how: &str, win: &str, net: f32) -> Value {
    json!({"t": "end", "how": how, "win": win, "net": round(net, 2)})
}

/// The hand stops before there is a winner. `why` tells the player the reason.
fn stop(why: &str) -> Value {
    json!({"t": "end", "how": "stop", "why": why})
}

fn option((name, to): (&str, f32), freq: f32, ev: f32, next: Value) -> Value {
    json!({"act": name, "to": round(to, 2), "f": round(freq, 3), "ev": round(ev, 3), "next": next})
}

/// What a bet, raise or all-in meets: how often it takes the pot at once, and the player's equity
/// against the hands that go on.
struct Answer {
    fold: f32,
    equity: Option<f32>,
}

impl Answer {
    fn add_to(&self, option: &mut Value) {
        option["fold"] = json!(round(self.fold, 3));
        if let Some(e) = self.equity {
            option["eq"] = json!(round(e, 3));
        }
    }
}

/// Reads the answer to the bet just played, for one exact hand of the player.
fn answer(game: &mut PostFlopGame, side: usize, hand: usize) -> Option<Answer> {
    let here = game.history().to_vec();
    let (a, b) = game.private_cards(side)[hand];
    let actions = game.available_actions();
    let theirs = game.private_cards(1 - side).to_vec();
    let strategy = game.strategy();
    let weights = game.weights(1 - side).to_vec();
    // How much of the other player's range takes each action. Our own cards can't be in it.
    let mass: Vec<f32> = (0..actions.len())
        .map(|x| {
            (0..theirs.len())
                .filter(|&i| ![theirs[i].0, theirs[i].1].iter().any(|c| [a, b].contains(c)))
                .map(|i| weights[i] * strategy[x * theirs.len() + i])
                .sum()
        })
        .collect();
    let total: f32 = mass.iter().sum();
    if total <= 0.0 {
        return None;
    }
    let (mut on, mut equity) = (0.0, 0.0);
    for x in (0..actions.len()).filter(|&x| actions[x] != Action::Fold && mass[x] > 0.0) {
        game.play(x);
        game.cache_normalized_weights();
        equity += mass[x] * game.equity(side)[hand];
        on += mass[x];
        game.apply_history(&here);
    }
    // Too few hands go on to say anything about them.
    let equity = (on / total > 0.002).then(|| equity / on);
    Some(Answer { fold: 1.0 - on / total, equity })
}

impl<'a> Builder<'a> {
    pub fn new(table: &'a Preflop<'a>, deal: Deal, preflop_only: bool) -> Self {
        Builder { table, deal, preflop_only, solves: Vec::new(), flops: HashMap::new() }
    }

    fn class(&self, seat: usize) -> usize {
        let (a, b) = self.deal.holes[seat];
        class_of(a, b)
    }

    /// The same place in a hand always gets the same draw, whatever was explored before it.
    fn rng(&self, salt: u64) -> Rng {
        Rng::new(self.deal.seed.wrapping_mul(1_000_003) ^ salt.wrapping_mul(0x9E37_79B9))
    }

    /// `None` when the player would face a decision where the preflop model left out a call,
    /// or gets no decision at all.
    pub fn outlook(&self) -> Option<Outlook> {
        let mut look =
            Outlook { situation: Situation::FirstIn, flops: Vec::new(), main_line_sees_flop: false, gap: -1.0, best_is_fold: false };
        self.scout(0, true, &mut look)?;
        (look.gap >= 0.0).then_some(look)
    }

    fn situation(&self, paid: &[f32]) -> Situation {
        let hero = self.deal.hero;
        let blinds = self.table.players - 2;
        let bet = paid.iter().fold(0f32, |a, &b| a.max(b));
        let entered = (0..hero).filter(|&p| paid[p] >= bet).count();
        match (bet > 1.0, entered) {
            (false, 0) => Situation::FirstIn,
            (false, _) => Situation::Limped,
            (true, 1) if hero == blinds + 1 => Situation::BigBlind,
            (true, 1) => Situation::Raised,
            (true, _) => Situation::RaisedAndCalled,
        }
    }

    fn scout(&self, id: usize, main: bool, look: &mut Outlook) -> Option<()> {
        match &self.table.nodes[id].kind {
            Kind::Won { .. } | Kind::ThreeWay { .. } => {}
            Kind::Showdown { flop, .. } => {
                if *flop {
                    look.main_line_sees_flop |= main;
                    look.flops.push(id);
                }
            }
            Kind::Decision { player, no_call, actions, children } => {
                let h = self.class(*player);
                let mix: Vec<f32> = self.table.average(id).iter().map(|a| a[h]).collect();
                if *player != self.deal.hero {
                    return self.scout(children[self.rng(id as u64).pick(&mix)], main, look);
                }
                if *no_call {
                    return None;
                }
                let best = (0..mix.len()).max_by(|&a, &b| mix[a].total_cmp(&mix[b])).unwrap();
                if look.gap < 0.0 {
                    look.situation = self.situation(&self.table.nodes[id].paid[..self.table.players]);
                    let mut ev = self.table.ev(id, h);
                    ev.sort_by(|a, b| b.total_cmp(a));
                    look.gap = ev[0] - ev[1];
                    look.best_is_fold = actions[best] == Act::Fold;
                }
                for (a, &child) in children.iter().enumerate() {
                    if actions[a] != Act::Fold {
                        self.scout(child, main && a == best, look)?;
                    }
                }
            }
        }
        Some(())
    }

    pub fn build(&mut self) -> Result<Value, String> {
        let tree = self.preflop(0, &[[1.0; CLASSES]; 8], None)?;
        let d = &self.deal;
        Ok(json!({
            "id": format!("{:x}", d.seed),
            "players": self.table.players,
            "stack": self.table.stack,
            "seats": seat_names(self.table.players),
            "hero": d.hero,
            "cards": d.holes.iter().map(|h| [card_name(h.0), card_name(h.1)]).collect::<Vec<_>>(),
            "board": d.board.iter().map(|&c| card_name(c)).collect::<Vec<_>>(),
            "tree": tree,
        }))
    }

    /// The same as `answer`, for a raise before the flop: the others decide one after the other, and
    /// the equity is against the first one who goes on.
    fn preflop_answer(&self, mut id: usize, reach: &[[f32; CLASSES]; 8], h: usize) -> Answer {
        let tables = self.table.tables();
        let (mut all_fold, mut on, mut equity) = (1.0, 0.0, 0.0);
        while let Kind::Decision { player, children, .. } = &self.table.nodes[id].kind {
            let fold = self.table.average(id)[0];
            let (mut total, mut stays, mut won) = (0.0, 0.0, 0.0);
            for v in 0..CLASSES {
                let w = tables.prob[h][v] * reach[*player][v];
                total += w;
                stays += w * (1.0 - fold[v]);
                won += w * (1.0 - fold[v]) * tables.equity[h][v];
            }
            let total = f32::max(total, 1e-12);
            on += all_fold * stays / total;
            equity += all_fold * won / total;
            all_fold *= 1.0 - stays / total;
            id = children[0];
        }
        Answer { fold: all_fold, equity: (on > 0.002).then(|| equity / on) }
    }

    /// Equity against the range of one opponent before the flop.
    fn preflop_equity(&self, range: &[f32; CLASSES], h: usize) -> f64 {
        let tables = self.table.tables();
        let w = |v: usize| tables.prob[h][v] * range[v];
        let total: f32 = (0..CLASSES).map(w).sum();
        let won: f32 = (0..CLASSES).map(|v| w(v) * tables.equity[h][v]).sum();
        round(won / total.max(1e-12), 3)
    }

    /// `rival` is whoever raised last, or limped in first when nobody raised.
    fn preflop(&mut self, id: usize, reach: &[[f32; CLASSES]; 8], rival: Option<usize>) -> Result<Value, String> {
        let table = self.table;
        let node = &table.nodes[id];
        let hero = self.deal.hero;
        match &node.kind {
            Kind::Won { winner } if *winner == hero => Ok(end("fold", "hero", node.pot - node.paid[hero])),
            Kind::Won { .. } => Ok(end("fold", "villain", -node.paid[hero])),
            Kind::ThreeWay { .. } => Ok(stop("three_way")),
            Kind::Showdown { flop: true, .. } if self.preflop_only => Ok(stop("preflop_only")),
            // Nothing to solve when no hand of the player's takes this line.
            Kind::Showdown { flop: true, .. } if reach[hero].iter().all(|&w| w < 0.01) => Ok(stop("off_line")),
            Kind::Showdown { oop, ip, flop, .. } => {
                let paid = node.paid[hero];
                let behind = table.cap(*oop).min(table.cap(*ip)) - paid;
                let pot = Pot {
                    hero_side: (*ip == hero) as usize,
                    villain_seat: if *ip == hero { *oop } else { *ip },
                    paid,
                    start_pot: (node.pot * UNIT).round() as i32,
                    stack: (behind * UNIT).round() as i32,
                };
                if !flop {
                    return Ok(self.showdown(&pot, 0));
                }
                if let Some(done) = self.flops.get(&id) {
                    return Ok(done.clone());
                }
                let mut ranges = [Range::new(), Range::new()];
                for (range, seat) in ranges.iter_mut().zip([*oop, *ip]) {
                    let top = reach[seat].iter().fold(1e-9f32, |a, &b| a.max(b));
                    for a in 0..52u8 {
                        for b in a + 1..52 {
                            let w = reach[seat][class_of(a, b)] / top;
                            if w >= 0.03 {
                                range.set_weight_by_cards(a, b, w);
                            }
                        }
                    }
                }
                let board = self.deal.board[..3].to_vec();
                let cards: Vec<String> = board.iter().map(|&c| card_name(c)).collect();
                let spot = Spot { ranges, board, pot: pot.start_pot, stack: pot.stack };
                let value = json!({"t": "deal", "cards": cards, "next": self.street(&pot, 0, spot)?});
                self.flops.insert(id, value.clone());
                Ok(value)
            }
            Kind::Decision { player, actions, children, .. } => {
                let (p, h) = (*player, self.class(*player));
                let average = table.average(id);
                let mix: Vec<f32> = average.iter().map(|a| a[h]).collect();
                let after = |a: usize| {
                    let mut r = *reach;
                    r[p].iter_mut().zip(&average[a]).for_each(|(x, y)| *x *= y);
                    r
                };
                if p != hero {
                    let a = self.rng(id as u64).pick(&mix);
                    let (name, to) = preflop_action(actions[a]);
                    let enters = matches!(actions[a], Act::Raise(_) | Act::AllIn(_)) || (actions[a] == Act::Call && rival.is_none());
                    let rival = if enters { Some(p) } else { rival };
                    let next = self.preflop(children[a], &after(a), rival)?;
                    return Ok(json!({"t": "act", "seat": p, "act": name, "to": round(to, 2), "next": next}));
                }
                let ev = table.ev(id, h);
                let mut options = Vec::new();
                for (a, &child) in children.iter().enumerate() {
                    let next = match actions[a] {
                        Act::Fold => end("fold", "villain", -node.paid[p]),
                        _ => self.preflop(child, &after(a), rival)?,
                    };
                    let mut value = option(preflop_action(actions[a]), mix[a], ev[a], next);
                    if matches!(actions[a], Act::Raise(_) | Act::AllIn(_)) {
                        self.preflop_answer(child, &after(a), h).add_to(&mut value);
                    }
                    options.push(value);
                }
                let mut value = json!({"t": "hero", "street": 0, "pot": round(node.pot, 2), "options": options});
                if let Some(q) = rival {
                    value["eq"] = json!(self.preflop_equity(&reach[q], h));
                }
                Ok(value)
            }
        }
    }

    /// Both players stay in to the end: compare their hands on the full board.
    fn showdown(&self, pot: &Pot, added: i32) -> Value {
        let strength = |seat: usize| {
            let (a, b) = self.deal.holes[seat];
            let mut seven = vec![a, b];
            seven.extend(&self.deal.board);
            evaluate(&seven)
        };
        let total = bb(pot.start_pot + 2 * added);
        let (win, got) = match strength(self.deal.hero).cmp(&strength(pot.villain_seat)) {
            std::cmp::Ordering::Greater => ("hero", total),
            std::cmp::Ordering::Equal => ("split", total / 2.0),
            std::cmp::Ordering::Less => ("villain", 0.0),
        };
        let mut value = end("showdown", win, got - pot.paid - bb(added));
        value["seat"] = json!(pot.villain_seat);
        value
    }

    /// Solves from the given board on and writes out the lines on the cards that will come.
    /// `added` is what each player has put in after the flop, up to here.
    fn street(&mut self, pot: &Pot, added: i32, mut spot: Spot) -> Result<Value, String> {
        let hero = self.deal.holes[self.deal.hero];
        let villain = self.deal.holes[pot.villain_seat];
        for (side, hand) in [(pot.hero_side, hero), (1 - pot.hero_side, villain)] {
            let w = spot.ranges[side].get_weight_by_cards(hand.0, hand.1);
            spot.ranges[side].set_weight_by_cards(hand.0, hand.1, w.max(TRACE));
        }
        let index = |game: &PostFlopGame, side: usize, hand: (u8, u8)| {
            let sorted = (hand.0.min(hand.1), hand.0.max(hand.1));
            game.private_cards(side).iter().position(|&c| c == sorted).unwrap()
        };
        let from_turn = spot.board.len() == 4;
        let limits = if from_turn { &postflop::TURN } else { &postflop::FLOP };
        let river = from_turn.then_some(self.deal.board[4]);
        let mut solved = postflop::solve(&spot, limits, |game| {
            let i = index(game, pot.hero_side, hero);
            keep_alive(game, pot.hero_side, i, river);
        })?;
        self.solves.push(json!({
            "from": if from_turn { "turn" } else { "flop" },
            "exploitable_pct_of_pot": round(solved.exploitability * 100.0, 2),
            "seconds": round(solved.seconds as f32, 1),
            "memory_gb": round(solved.memory_gb as f32, 2),
        }));
        let hands = [
            index(&solved.game, pot.hero_side, hero),
            index(&solved.game, 1 - pot.hero_side, villain),
        ];
        // Turns are solved once the flop has been read and dropped, to save memory.
        let mut turns = Vec::new();
        let mut value = self.line(&mut solved.game, pot, added, hands, river, &mut turns, "", Action::None);
        drop(solved);
        for turn in turns {
            let next = Spot {
                ranges: turn.ranges,
                board: self.deal.board[..4].to_vec(),
                pot: pot.start_pot + 2 * turn.added,
                stack: pot.stack - turn.added,
            };
            let next = self.street(pot, turn.added, next)?;
            *value.pointer_mut(&turn.path).unwrap() =
                json!({"t": "deal", "cards": [card_name(self.deal.board[3])], "next": next});
        }
        Ok(value)
    }

    #[allow(clippy::too_many_arguments)]
    fn line(
        &self,
        game: &mut PostFlopGame,
        pot: &Pot,
        added: i32,
        hands: [usize; 2],
        river: Option<u8>,
        turns: &mut Vec<Pending>,
        path: &str,
        last: Action,
    ) -> Value {
        let here = game.history().to_vec();
        let bets = game.total_bet_amount();
        let mine = added + bets[pot.hero_side];
        let theirs = added + bets[1 - pot.hero_side];
        if game.is_terminal_node() {
            // After a fold, the player who folded has put in less.
            return if last != Action::Fold {
                self.showdown(pot, mine.min(theirs))
            } else if mine > theirs {
                end("fold", "hero", bb(pot.start_pot + theirs) - pot.paid)
            } else {
                end("fold", "villain", -pot.paid - bb(mine))
            };
        }
        if game.is_chance_node() {
            if let Some(card) = river {
                game.play(card as usize);
                let next = self.line(game, pot, added, hands, river, turns, &format!("{path}/next"), Action::None);
                game.apply_history(&here);
                return json!({"t": "deal", "cards": [card_name(card)], "next": next});
            }
            let mut ranges = [Range::new(), Range::new()];
            for (side, range) in ranges.iter_mut().enumerate() {
                let weights = game.weights(side);
                let top = weights.iter().fold(1e-9f32, |a, &b| a.max(b));
                for (&(a, b), &w) in game.private_cards(side).iter().zip(weights) {
                    if w / top >= 0.005 {
                        range.set_weight_by_cards(a, b, w / top);
                    }
                }
            }
            turns.push(Pending { path: path.to_string(), added: mine, ranges });
            return Value::Null;
        }

        let actions = game.available_actions();
        let side = game.current_player();
        let is_hero = side == pot.hero_side;
        let hand = hands[!is_hero as usize];
        let n = game.private_cards(side).len();
        let strategy = game.strategy();
        let mix: Vec<f32> = (0..actions.len()).map(|a| strategy[a * n + hand]).collect();
        if !is_hero {
            let salt = here.iter().fold(added as u64 + 17, |s, &a| s.wrapping_mul(131).wrapping_add(a as u64 + 1));
            let a = self.rng(salt).pick(&mix);
            let (name, to) = postflop_action(actions[a]);
            game.play(a);
            let next = self.line(game, pot, added, hands, river, turns, &format!("{path}/next"), actions[a]);
            game.apply_history(&here);
            return json!({"t": "act", "seat": pot.villain_seat, "act": name, "to": round(to, 2), "next": next});
        }
        let street = game.current_board().len() - 2;
        game.cache_normalized_weights();
        let ev = game.expected_values_detail(side);
        let equity = game.equity(side)[hand];
        let mut options = Vec::new();
        for (a, &action) in actions.iter().enumerate() {
            game.play(a);
            let deeper = format!("{path}/options/{a}/next");
            let is_bet = matches!(action, Action::Bet(_) | Action::Raise(_) | Action::AllIn(_));
            let met = if is_bet { answer(game, side, hand) } else { None };
            let next = self.line(game, pot, added, hands, river, turns, &deeper, action);
            game.apply_history(&here);
            let mut value = option(postflop_action(action), mix[a], ev[a * n + hand] / UNIT, next);
            if let Some(met) = met {
                met.add_to(&mut value);
            }
            options.push(value);
        }
        let total = bb(pot.start_pot + mine + theirs);
        json!({"t": "hero", "street": street, "pot": round(total, 2), "eq": round(equity, 3), "options": options})
    }
}

/// Gives the player's own hand at least a trace of every action on the lines we will show.
/// Without it the solver reports no EV after an action it never takes.
fn keep_alive(game: &mut PostFlopGame, side: usize, hand: usize, river: Option<u8>) {
    if game.is_terminal_node() {
        return;
    }
    let here = game.history().to_vec();
    if game.is_chance_node() {
        if let Some(card) = river {
            game.play(card as usize);
            keep_alive(game, side, hand, river);
            game.apply_history(&here);
        }
        return;
    }
    let count = game.available_actions().len();
    if game.current_player() == side && count > 1 {
        let n = game.private_cards(side).len();
        let strategy = game.strategy();
        let mut lock = vec![0f32; count * n];
        for a in 0..count {
            lock[a * n + hand] = strategy[a * n + hand].max(TRACE);
        }
        game.lock_current_strategy(&lock);
    }
    for a in 0..count {
        game.play(a);
        keep_alive(game, side, hand, river);
        game.apply_history(&here);
    }
}
