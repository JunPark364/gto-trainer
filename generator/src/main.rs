//! Usage: generator <output folder> <number of problems> <first seed>
//!
//! Writes one JSON file per problem, an `index.json` listing them, and `report.json` with the
//! accuracy and time of every solve.

mod cards;
mod postflop;
mod preflop;
mod problem;

use cards::{Rng, Tables};
use preflop::{Preflop, ANTE};
use problem::{Builder, Deal, Situation};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Instant;

const STACKS: [f32; 8] = [10.0, 15.0, 20.0, 30.0, 40.0, 50.0, 75.0, 100.0];
/// How often each kind of first decision comes up, out of 10. Dealt at random, almost every hand
/// would be a fold, or the big blind facing a raise.
const SITUATIONS: [(Situation, usize); 5] = [
    (Situation::FirstIn, 3),
    (Situation::Raised, 3),
    (Situation::BigBlind, 2),
    (Situation::Limped, 1),
    (Situation::RaisedAndCalled, 1),
];
const PREFLOP_ITERATIONS: usize = 300;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() != 3 {
        eprintln!("usage: generator <output folder> <number of problems> <first seed>");
        std::process::exit(2);
    }
    let out = Path::new(&args[0]);
    let count: u64 = args[1].parse().expect("number of problems");
    let seed: u64 = args[2].parse().expect("first seed");
    std::fs::create_dir_all(out).expect("output folder");
    let write = |name: &str, value: &Value| {
        std::fs::write(out.join(name), value.to_string()).expect(name);
    };
    // Adds an entry to a list file, replacing the one with the same id.
    let record = |name: &str, entry: Value| {
        let text = std::fs::read_to_string(out.join(name)).unwrap_or("[]".into());
        let mut list: Vec<Value> = serde_json::from_str(&text).expect(name);
        list.retain(|x| x["id"] != entry["id"]);
        list.push(entry);
        write(name, &json!(list));
    };
    let tenth = |x: f64| (x * 10.0).round() / 10.0;

    let tables = Tables::load_or_build(Path::new("equity.bin"), 8000);
    for i in 0..count {
        let start = Instant::now();
        let mut rng = Rng::new(seed + i);
        let players = 3 + rng.below(6);
        let stack = STACKS[rng.below(STACKS.len())];
        // 7 of 10 problems can go past the flop, the others are preflop decisions only.
        let wants_flop = rng.below(10) < 7;

        // Hands that go past the flop never start with a fold, so most of the others do.
        let wants_fold = !wants_flop && rng.below(3) < 2;

        let mut table = Preflop::new(players, stack, ANTE, false, &tables);
        let gain = table.solve(PREFLOP_ITERATIONS);
        let preflop_seconds = start.elapsed().as_secs_f64();

        let mut draw = rng.below(10);
        let (wanted, _) = SITUATIONS
            .into_iter()
            .find(|&(_, weight)| {
                let hit = draw < weight;
                draw = draw.wrapping_sub(weight);
                hit
            })
            .unwrap();
        let mut find = |wanted: Option<Situation>| {
            (0..100_000).find_map(|_| {
                let b = Builder::new(&table, Deal::random(rng.next() >> 16, players), !wants_flop);
                let look = b.outlook()?;
                let fits = if wants_flop {
                    look.main_line_sees_flop && look.flops.len() <= 2
                } else {
                    look.gap < 0.3 && look.best_is_fold == wants_fold
                };
                (fits && wanted.is_none_or(|w| w == look.situation)).then_some((b, look.situation))
            })
        };
        // Some situations can't come up, such as a caller in between with three players.
        let deal = find(Some(wanted)).or_else(|| find(None));
        let Some((mut builder, situation)) = deal else {
            eprintln!("seed {}: {players} players, {stack} BB: no fitting deal", seed + i);
            continue;
        };
        eprintln!("seed {}: {players} players, {stack} BB, flop {wants_flop}, preflop {preflop_seconds:.1}s", seed + i);
        let problem = match builder.build() {
            Ok(problem) => problem,
            Err(e) => {
                eprintln!("seed {}: {players} players, {stack} BB: skipped, {e}", seed + i);
                continue;
            }
        };
        let id = problem["id"].as_str().unwrap();
        write(&format!("{id}.json"), &problem);
        record("index.json", json!({"id": id, "players": players, "stack": stack, "flop": wants_flop, "fold": wants_fold, "situation": situation.name()}));
        let entry = json!({
            "id": id, "seed": seed + i, "players": players, "stack": stack, "situation": situation.name(),
            "bytes": problem.to_string().len(),
            "seconds": tenth(start.elapsed().as_secs_f64()),
            "preflop_seconds": tenth(preflop_seconds),
            "preflop_gain_bb": gain,
            "solves": builder.solves,
        });
        println!("{entry}");
        record("report.json", entry);
    }
}
