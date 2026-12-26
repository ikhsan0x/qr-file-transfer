//! Cuts out long passages that appeared before.
//!
//! PPMd predicts each byte from the few before it, so it still pays a little for
//! every byte of a passage it has seen, and forgets old ones. Documents and
//! screenshots repeat whole pages and areas. Cutting those out first makes them
//! smaller and spares PPMd the work.

use crate::bytes::{Broken, Reader, Result, put};

/// Shorter repeats are cheaper to predict than to point at.
const SHORTEST: usize = 400;
/// Bytes that are hashed to find a repeat.
const WINDOW: usize = 24;
const FACTOR: u32 = 0x9E37_79B1;

fn hash(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0, |hash: u32, &byte| {
        hash.wrapping_mul(FACTOR).wrapping_add(byte as u32 + 1)
    })
}

/// Returns the cuts as (bytes kept before it, length, distance) and what is left.
pub fn cut(data: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let mut cuts = Vec::new();
    if data.len() < SHORTEST + WINDOW {
        return (cuts, data.to_vec());
    }
    let mut kept = Vec::with_capacity(data.len() / 2);
    let bits = data.len().ilog2().clamp(10, 20);
    // Positions plus one, zero means empty.
    let mut seen = vec![0u32; 1 << bits];
    let leaving = (0..WINDOW).fold(1u32, |power, _| power.wrapping_mul(FACTOR));

    let (mut at, mut from) = (0, 0);
    // The last repeat that was too short, so that it is not measured at every step.
    let mut dull = (0, 0);
    let mut rolling = hash(&data[..WINDOW]);
    loop {
        let slot = (rolling.wrapping_mul(0x85EB_CA77) >> (32 - bits)) as usize;
        if let Some(earlier) = (seen[slot] as usize).checked_sub(1)
            && (at - earlier != dull.0 || at >= dull.1)
            && data[earlier..earlier + WINDOW] == data[at..at + WINDOW]
        {
            let same = |(a, b): &(&u8, &u8)| a == b;
            let forward = data[earlier..]
                .iter()
                .zip(&data[at..])
                .take_while(same)
                .count();
            let back = (data[..earlier].iter().rev())
                .zip(data[from..at].iter().rev())
                .take_while(same)
                .count();
            if forward + back >= SHORTEST {
                let start = at - back;
                put(&mut cuts, start - from);
                put(&mut cuts, forward + back - SHORTEST);
                put(&mut cuts, at - earlier);
                kept.extend_from_slice(&data[from..start]);
                at += forward;
                from = at;
                if at + WINDOW >= data.len() {
                    break;
                }
                rolling = hash(&data[at..at + WINDOW]);
                continue;
            }
            dull = (at - earlier, at + forward);
        }
        // Every 16th position is enough to notice long repeats.
        if at & 15 == 0 {
            seen[slot] = at as u32 + 1;
        }
        if at + WINDOW >= data.len() {
            break;
        }
        rolling = (rolling.wrapping_mul(FACTOR))
            .wrapping_add(data[at + WINDOW] as u32 + 1)
            .wrapping_sub(leaving.wrapping_mul(data[at] as u32 + 1));
        at += 1;
    }
    kept.extend_from_slice(&data[from..]);
    (cuts, kept)
}

/// Reverses `cut`. `length` is the size of the original.
pub fn paste(cuts: &[u8], kept: &[u8], length: usize) -> Result<Vec<u8>> {
    let mut data = Vec::with_capacity(length);
    let (mut cuts, mut kept) = (Reader(cuts), Reader(kept));
    while !cuts.0.is_empty() {
        data.extend_from_slice(kept.take(cuts.number()?)?);
        let repeat = cuts.number()? + SHORTEST;
        let distance = cuts.number()?;
        if distance == 0 || distance > data.len() || repeat > length.saturating_sub(data.len()) {
            return Err(Broken);
        }
        let start = data.len() - distance;
        // A repeat may overlap itself, then it grows by what is already there.
        let mut left = repeat;
        while left > 0 {
            let step = left.min(data.len() - start);
            data.extend_from_within(start..start + step);
            left -= step;
        }
    }
    data.extend_from_slice(kept.0);
    if data.len() == length {
        Ok(data)
    } else {
        Err(Broken)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::noise;

    fn round_trip(data: &[u8]) -> usize {
        let (cuts, kept) = cut(data);
        assert!(paste(&cuts, &kept, data.len()) == Ok(data.to_vec()));
        cuts.len() + kept.len()
    }

    #[test]
    fn repeats_near_far_and_overlapping_come_back() {
        let block = noise(5_000, 1);
        assert_eq!(round_trip(&[]), 0);
        assert_eq!(round_trip(&block), 5_000);
        assert!(round_trip(&vec![7; 1_000_000]) < 40);
        assert!(round_trip(&b"abc".repeat(50_000)) < 60);
        let far = [
            &block[..],
            &noise(300_000, 2),
            &block,
            b"x",
            &block[17..],
            &block[..401],
        ]
        .concat();
        assert!(round_trip(&far) < 305_100);
    }

    #[test]
    fn damaged_cuts_are_refused() {
        let data = [noise(2_000, 3), noise(2_000, 3)].concat();
        let (cuts, kept) = cut(&data);
        assert!(!cuts.is_empty());
        assert_eq!(paste(&cuts, &kept, data.len() - 1), Err(Broken));
        assert_eq!(
            paste(&cuts[..cuts.len() - 1], &kept, data.len()),
            Err(Broken)
        );
        assert_eq!(paste(&[0, 0, 5], &kept, data.len()), Err(Broken));
    }
}
