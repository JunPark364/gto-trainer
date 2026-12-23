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
use problem::{Builder, Deal};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Instant;

const STACKS: [f32; 8] = [10.0, 15.0, 20.0, 30.0, 40.0, 50.0, 75.0, 100.0];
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

        let mut table = Preflop::new(players, stack, ANTE, false, &tables);
        let gain = table.solve(PREFLOP_ITERATIONS);
        let preflop_seconds = start.elapsed().as_secs_f64();

        let deal = (0..200_000).find_map(|_| {
            let b = Builder::new(&table, Deal::random(rng.next() >> 16, players));
            let look = b.outlook()?;
            let fits = if wants_flop {
                look.main_line_sees_flop && look.flops.len() <= 2
            } else {
                look.flops.is_empty() && look.gap < 0.3
            };
            fits.then_some(b)
        });
        let Some(mut builder) = deal else {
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
        record("index.json", json!({"id": id, "players": players, "stack": stack, "flop": wants_flop}));
        let entry = json!({
            "id": id, "seed": seed + i, "players": players, "stack": stack,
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
