//! Solves one two-player pot from the flop or the turn to the river.

use postflop_solver::*;
use std::time::Instant;

/// Chips per big blind in the postflop solver, which works with whole numbers.
pub const UNIT: f32 = 100.0;

pub struct Spot {
    /// Weight of every exact hand, out of position first.
    pub ranges: [Range; 2],
    /// Three cards (flop) or four (turn).
    pub board: Vec<u8>,
    /// In solver chips.
    pub pot: i32,
    pub stack: i32,
}

pub struct Limits {
    /// (first bets, raises) on the flop, turn and river.
    pub sizes: [(&'static str, &'static str); 3],
    pub iterations: u32,
    /// Stop once the strategy can be exploited for less than this share of the pot.
    pub target: f32,
}

const ALL_SIZES: (&str, &str) = ("30%,50%,70%,a", "2.5x,a");

/// The flop decides with every size, but looks at the turn and river with one bet size only.
/// With every size on every street a single flop needs 10 GB and more.
pub const FLOP: Limits = Limits {
    sizes: [ALL_SIZES, ("60%", "a"), ("60%", "a")],
    iterations: 240,
    target: 0.01,
};

/// From the turn on, everything is solved again with every size.
pub const TURN: Limits = Limits {
    sizes: [ALL_SIZES; 3],
    iterations: 400,
    target: 0.003,
};

pub struct Solved {
    pub game: PostFlopGame,
    /// As a share of the pot.
    pub exploitability: f32,
    pub seconds: f64,
    pub memory_gb: f64,
}

/// Lets each street have one sized raise; after that only an all-in is left.
fn drop_second_raises(tree: &mut ActionTree) {
    fn collect(tree: &mut ActionTree, raises: usize, found: &mut Vec<Vec<Action>>) {
        if tree.is_terminal_node() {
            return;
        }
        let here = tree.history().to_vec();
        for action in tree.available_actions().to_vec() {
            let raises = match action {
                Action::Raise(_) => raises + 1,
                Action::Fold => continue,
                Action::Check | Action::Call | Action::Chance(_) => 0,
                _ => raises,
            };
            let mut line = here.clone();
            line.push(action);
            if raises > 1 {
                found.push(line);
                continue;
            }
            tree.apply_history(&line).unwrap();
            collect(tree, raises, found);
        }
    }
    let mut found = Vec::new();
    tree.back_to_root();
    collect(tree, 0, &mut found);
    for line in found {
        tree.remove_line(&line).unwrap();
    }
    tree.back_to_root();
}

/// Runs the solver. `before_finish` can still adjust the converged strategy.
pub fn solve(spot: &Spot, limits: &Limits, before_finish: impl FnOnce(&mut PostFlopGame)) -> Result<Solved, String> {
    let start = Instant::now();
    let mut flop = [spot.board[0], spot.board[1], spot.board[2]];
    flop.sort_unstable();
    let cards = CardConfig {
        range: spot.ranges,
        flop,
        turn: spot.board.get(3).copied().unwrap_or(NOT_DEALT),
        river: NOT_DEALT,
    };
    let sizes = |street: usize| -> Result<[BetSizeOptions; 2], String> {
        let one = BetSizeOptions::try_from(limits.sizes[street])?;
        Ok([one.clone(), one])
    };
    let mut tree = ActionTree::new(TreeConfig {
        initial_state: if spot.board.len() == 3 { BoardState::Flop } else { BoardState::Turn },
        starting_pot: spot.pot,
        effective_stack: spot.stack,
        flop_bet_sizes: sizes(0)?,
        turn_bet_sizes: sizes(1)?,
        river_bet_sizes: sizes(2)?,
        force_allin_threshold: 0.15,
        ..Default::default()
    })?;
    drop_second_raises(&mut tree);
    let mut game = PostFlopGame::with_config(cards, tree)?;
    let memory_gb = game.memory_usage().1 as f64 / (1u64 << 30) as f64;
    if memory_gb > 9.0 {
        return Err(format!("needs {memory_gb:.1} GB"));
    }
    game.allocate_memory(true);
    eprintln!("  {} cards, pot {}, stack {}, {memory_gb:.2} GB", spot.board.len(), spot.pot, spot.stack);
    let mut exploitability = f32::MAX;
    for i in 0..limits.iterations {
        solve_step(&game, i);
        if (i + 1) % 20 == 0 {
            exploitability = compute_exploitability(&game) / spot.pot as f32;
            if exploitability <= limits.target {
                break;
            }
        }
    }
    before_finish(&mut game);
    finalize(&mut game);
    Ok(Solved { game, exploitability, seconds: start.elapsed().as_secs_f64(), memory_gb })
}
