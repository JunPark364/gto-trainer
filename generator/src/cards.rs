//! Cards, the 169 starting-hand classes, hand evaluation and preflop equities.
//! A card is `4 * rank + suit` (2 = rank 0, suits c d h s), as in postflop-solver.

use rayon::prelude::*;
use std::path::Path;

pub const CLASSES: usize = 169;
pub type Matrix = Vec<[f32; CLASSES]>;

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed)
    }
    pub fn next(&mut self) -> u64 {
        // splitmix64
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    pub fn unit(&mut self) -> f32 {
        (self.next() >> 40) as f32 / (1u64 << 24) as f32
    }
    /// Picks an index with probability proportional to its weight.
    pub fn pick(&mut self, weights: &[f32]) -> usize {
        let mut x = self.unit() * weights.iter().sum::<f32>();
        for (i, &w) in weights.iter().enumerate() {
            x -= w;
            if x < 0.0 {
                return i;
            }
        }
        weights
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .unwrap()
            .0
    }
    pub fn deal(&mut self, n: usize) -> Vec<u8> {
        let mut deck: Vec<u8> = (0..52).collect();
        for i in 0..n {
            let j = i + self.below(52 - i);
            deck.swap(i, j);
        }
        deck.truncate(n);
        deck
    }
}

pub fn card_name(c: u8) -> String {
    let rank = b"23456789TJQKA"[c as usize / 4] as char;
    let suit = b"cdhs"[c as usize % 4] as char;
    format!("{rank}{suit}")
}

/// Class index: suited hands above the diagonal, offsuit below, pairs on it.
pub fn class_of(a: u8, b: u8) -> usize {
    let (hi, lo) = (a.max(b) as usize / 4, a.min(b) as usize / 4);
    if a % 4 == b % 4 {
        hi * 13 + lo
    } else {
        lo * 13 + hi
    }
}

/// (high rank, low rank, suited)
pub fn class_info(c: usize) -> (usize, usize, bool) {
    let (r, q) = (c / 13, c % 13);
    (r.max(q), r.min(q), r > q)
}

fn straight_high(mask: u32) -> u32 {
    for hi in (4..13).rev() {
        let need = 0b11111 << (hi - 4);
        if mask & need == need {
            return hi + 1;
        }
    }
    if mask & 0b1_0000_0000_1111 == 0b1_0000_0000_1111 {
        4
    } else {
        0
    }
}

fn top_bits(mut mask: u32, n: usize) -> u32 {
    let mut out = 0;
    for _ in 0..n {
        let hi = if mask == 0 { 0 } else { 31 - mask.leading_zeros() };
        out = out << 4 | hi;
        mask &= !(1 << hi);
    }
    out
}

/// Strength of the best five cards out of seven; larger is better.
pub fn evaluate(cards: &[u8]) -> u32 {
    let mut suits = [0u32; 4];
    let mut counts = [0u8; 13];
    for &c in cards {
        suits[c as usize % 4] |= 1 << (c / 4);
        counts[c as usize / 4] += 1;
    }
    let ranks = suits[0] | suits[1] | suits[2] | suits[3];
    let of = |n: u8| (0..13).fold(0u32, |m, r| if counts[r] == n { m | 1 << r } else { m });
    let hi = |m: u32| 31 - m.leading_zeros();

    let flush = suits.iter().copied().find(|s| s.count_ones() >= 5);
    if let Some(f) = flush {
        let s = straight_high(f);
        if s > 0 {
            return 8 << 20 | s;
        }
    }
    let (quads, trips, pairs) = (of(4), of(3), of(2));
    if quads != 0 {
        return 7 << 20 | hi(quads) << 4 | hi(ranks & !(1 << hi(quads)));
    }
    if trips != 0 {
        let t = hi(trips);
        let rest = (trips & !(1 << t)) | pairs;
        if rest != 0 {
            return 6 << 20 | t << 4 | hi(rest);
        }
    }
    if let Some(f) = flush {
        return 5 << 20 | top_bits(f, 5);
    }
    let s = straight_high(ranks);
    if s > 0 {
        return 4 << 20 | s;
    }
    if trips != 0 {
        let t = hi(trips);
        return 3 << 20 | t << 8 | top_bits(ranks & !(1 << t), 2);
    }
    if pairs.count_ones() >= 2 {
        let a = hi(pairs);
        let b = hi(pairs & !(1 << a));
        return 2 << 20 | a << 8 | b << 4 | hi(ranks & !(1 << a) & !(1 << b));
    }
    if pairs != 0 {
        let p = hi(pairs);
        return 1 << 20 | p << 12 | top_bits(ranks & !(1 << p), 3);
    }
    top_bits(ranks, 5)
}

pub struct Tables {
    /// `prob[h][v]`: chance that a random opponent hand is class `v`, given we hold class `h`.
    pub prob: Matrix,
    /// `equity[h][v]`: all-in preflop equity of `h` against `v`.
    pub equity: Matrix,
}

fn all_hands() -> Vec<(u8, u8, usize)> {
    let mut hands = Vec::with_capacity(1326);
    for a in 0..52u8 {
        for b in a + 1..52 {
            hands.push((a, b, class_of(a, b)));
        }
    }
    hands
}

fn overlaps(x: &(u8, u8, usize), y: &(u8, u8, usize)) -> bool {
    x.0 == y.0 || x.0 == y.1 || x.1 == y.0 || x.1 == y.1
}

impl Tables {
    /// Loads the equity table from `cache`, or samples `boards` random boards and saves it.
    pub fn load_or_build(cache: &Path, boards: usize) -> Tables {
        let hands = all_hands();
        let mut prob = vec![[0f32; CLASSES]; CLASSES];
        let mut size = [0f32; CLASSES];
        for x in &hands {
            size[x.2] += 1.0;
            for y in &hands {
                if !overlaps(x, y) {
                    prob[x.2][y.2] += 1.0;
                }
            }
        }
        for h in 0..CLASSES {
            for v in 0..CLASSES {
                prob[h][v] /= size[h] * 1225.0;
            }
        }
        if let Ok(bytes) = std::fs::read(cache) {
            if bytes.len() == CLASSES * CLASSES * 4 {
                let flat: Vec<f32> = bytes
                    .chunks_exact(4)
                    .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
                    .collect();
                let equity = flat.chunks_exact(CLASSES).map(|r| r.try_into().unwrap()).collect();
                return Tables { prob, equity };
            }
        }
        let zero = || vec![[0u32; 2]; CLASSES * CLASSES];
        // [points (2 = win, 1 = tie), pairs seen]
        let sums = (0..boards)
            .into_par_iter()
            .fold(zero, |mut acc, i| {
                let board = Rng::new(i as u64 * 7919 + 1).deal(5);
                let mut live: Vec<((u8, u8, usize), u32)> = Vec::with_capacity(1081);
                for h in &hands {
                    if !board.contains(&h.0) && !board.contains(&h.1) {
                        let mut seven = [h.0, h.1, 0, 0, 0, 0, 0];
                        seven[2..].copy_from_slice(&board);
                        live.push((*h, evaluate(&seven)));
                    }
                }
                for (x, sx) in &live {
                    for (y, sy) in &live {
                        if !overlaps(x, y) {
                            let cell = &mut acc[x.2 * CLASSES + y.2];
                            cell[0] += (sx > sy) as u32 + (sx >= sy) as u32;
                            cell[1] += 1;
                        }
                    }
                }
                acc
            })
            .reduce(zero, |mut a, b| {
                for (x, y) in a.iter_mut().zip(b) {
                    x[0] += y[0];
                    x[1] += y[1];
                }
                a
            });
        let mut equity = vec![[0.5f32; CLASSES]; CLASSES];
        for h in 0..CLASSES {
            for v in 0..CLASSES {
                let c = sums[h * CLASSES + v];
                equity[h][v] = c[0] as f32 / (2 * c[1]) as f32;
            }
        }
        let bytes: Vec<u8> = equity.iter().flatten().flat_map(|x| x.to_le_bytes()).collect();
        let _ = std::fs::write(cache, bytes);
        Tables { prob, equity }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cards(s: &str) -> Vec<u8> {
        s.split(' ')
            .map(|c| (0..52).find(|&i| card_name(i) == c).unwrap())
            .collect()
    }

    #[test]
    fn ranks_hands_in_order() {
        let order = [
            "2c 4d 6h 8s Tc Qd Ah",
            "2c 2d 6h 8s Tc Qd Ah",
            "2c 2d 6h 6s Tc Qd Ah",
            "2c 2d 2h 6s Tc Qd Ah",
            "Ac 2d 3h 4s 5c Qd Kh",
            "2c 3d 4h 5s 6c Qd Kh",
            "2c 4c 6c 8c Tc Qd Ah",
            "2c 2d 2h 6s 6c Qd Ah",
            "2c 2d 2h 2s Tc Qd Ah",
            "Ac 2c 3c 4c 5c Qd Kh",
            "Tc Jc Qc Kc Ac Qd Kh",
        ];
        let v: Vec<u32> = order.iter().map(|s| evaluate(&cards(s))).collect();
        assert!(v.windows(2).all(|w| w[0] < w[1]), "{v:?}");
    }

    #[test]
    fn seven_card_category_counts() {
        // Every 5-card hand, against the known counts of each category.
        let mut n = [0u32; 9];
        for a in 0..52u8 {
            for b in a + 1..52 {
                for c in b + 1..52 {
                    for d in c + 1..52 {
                        for e in d + 1..52 {
                            n[(evaluate(&[a, b, c, d, e]) >> 20) as usize] += 1;
                        }
                    }
                }
            }
        }
        assert_eq!(n, [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40]);
    }
}
