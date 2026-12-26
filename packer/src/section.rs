//! Compresses one kind of data: long repeats first, then PPMd.
//!
//! PPMd is a statistical model. It is the best of the methods that are quick
//! enough for a phone, see docs/COMPRESSION.md. Unpacking costs as much time and
//! memory as packing.

use crate::bytes::{Broken, Reader, Result, put};
use crate::repeats;
use ppmd_rust::{Ppmd7Decoder, Ppmd7Encoder};
use std::io::{Read, Write};

/// How many bytes PPMd looks back to predict the next one. Pictures want few,
/// repetitive text many, so a sample decides.
const ORDERS: [u8; 3] = [4, 8, 16];
/// The sample is made of pieces from all over the data.
const PIECES: usize = 4;
const PIECE: usize = 128 << 10;
/// Data that shrinks less than this is stored.
const WORTH_IT: f64 = 0.94;

fn memory(length: usize) -> u32 {
    (length * 16).clamp(1 << 20, 64 << 20) as u32
}

fn squeeze(data: &[u8], order: u8) -> Vec<u8> {
    let mut encoder = Ppmd7Encoder::new(Vec::new(), order.into(), memory(data.len())).unwrap();
    encoder.write_all(data).unwrap();
    encoder.finish(false).unwrap()
}

/// Size of a short piece of data after packing.
pub fn estimate(data: &[u8]) -> usize {
    squeeze(data, ORDERS[0]).len()
}

/// One kind of data, ready to be packed.
pub struct Section {
    length: usize,
    cuts: Vec<u8>,
    kept: Vec<u8>,
    /// Zero stores the data as it is.
    order: u8,
    /// Roughly what it will take in the packed file.
    pub estimate: usize,
}

impl Section {
    pub fn new(data: &[u8]) -> Section {
        let (cuts, kept) = repeats::cut(data);
        let mut section = Section {
            length: data.len(),
            estimate: cuts.len() + kept.len(),
            cuts,
            kept,
            order: 0,
        };
        section.choose_order();
        section
    }

    pub fn uses_ppmd(&self) -> bool {
        self.order > 0
    }

    fn choose_order(&mut self) {
        let kept = &self.kept[..];
        if kept.is_empty() {
            return;
        }
        let sample = if kept.len() <= PIECES * PIECE {
            kept.to_vec()
        } else {
            let gap = (kept.len() - PIECE) / (PIECES - 1);
            (0..PIECES)
                .flat_map(|i| &kept[i * gap..][..PIECE])
                .copied()
                .collect()
        };
        let share = |sample: &[u8], order| {
            (
                squeeze(sample, order).len() as f64 / sample.len() as f64,
                order,
            )
        };
        // Data that does not compress takes PPMd the longest, so ask only once.
        let part = &sample[..sample.len().min(PIECE)];
        if sample.len() == PIECES * PIECE && share(part, ORDERS[0]).0 > 0.99 {
            return;
        }
        let sizes = ORDERS.map(|order| share(&sample, order));
        let (share, order) = sizes
            .into_iter()
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .unwrap();
        if share < WORTH_IT {
            self.order = order;
            self.estimate = self.cuts.len() + (kept.len() as f64 * share) as usize;
        }
    }

    /// Appends lengths, order, cuts and the packed bytes. Returns how many bytes
    /// PPMd made.
    pub fn write(self, out: &mut Vec<u8>) -> usize {
        put(out, self.length);
        if self.length == 0 {
            return 0;
        }
        let uses_ppmd = self.uses_ppmd();
        let length = self.kept.len();
        let packed = if self.order > 0 {
            squeeze(&self.kept, self.order)
        } else {
            self.kept
        };
        out.push(self.order);
        put(out, self.cuts.len());
        put(out, length);
        put(out, packed.len());
        out.extend_from_slice(&self.cuts);
        out.extend_from_slice(&packed);
        if uses_ppmd { packed.len() } else { 0 }
    }
}

/// Reads what `write` wrote. `room` is the memory that may still be used.
pub fn read(input: &mut Reader, room: &mut usize) -> Result<Vec<u8>> {
    let length = input.number()?;
    if length == 0 {
        return Ok(Vec::new());
    }
    *room = room.checked_sub(length).ok_or(Broken)?;
    let order = input.byte()?;
    let cuts = input.number()?;
    let kept = input.number()?;
    let packed = input.number()?;
    let cuts = input.take(cuts)?;
    let packed = input.take(packed)?;
    if order == 0 {
        return repeats::paste(cuts, packed, length);
    }
    if kept > length {
        return Err(Broken);
    }
    let mut data = vec![0; kept];
    Ppmd7Decoder::new(packed, order.into(), memory(kept))
        .map_err(|_| Broken)?
        .read_exact(&mut data)
        .map_err(|_| Broken)?;
    if cuts.is_empty() && kept == length {
        Ok(data)
    } else {
        repeats::paste(cuts, &data, length)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::{noise, text};

    fn round_trip(data: &[u8]) -> usize {
        let mut out = Vec::new();
        Section::new(data).write(&mut out);
        let mut input = Reader(&out);
        let mut room = data.len();
        assert!(read(&mut input, &mut room) == Ok(data.to_vec()));
        assert_eq!((input.0.len(), room), (0, 0));
        out.len()
    }

    #[test]
    fn text_shrinks_and_noise_is_stored() {
        assert_eq!(round_trip(&[]), 1);
        round_trip(&[1]);
        let words = text(700_000);
        assert!(round_trip(&words) < words.len() / 4);
        assert!(!Section::new(&noise(600_000, 4)).uses_ppmd());
        assert!(round_trip(&noise(600_000, 4)) < 600_020);
    }

    #[test]
    fn more_memory_than_allowed_is_refused() {
        let mut out = Vec::new();
        Section::new(&vec![0; 100_000]).write(&mut out);
        assert_eq!(read(&mut Reader(&out), &mut 99_999), Err(Broken));
    }
}
