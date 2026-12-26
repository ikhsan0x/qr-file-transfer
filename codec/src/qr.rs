//! Minimal QR Code builder tuned for a constant stream of equally sized symbols.
//!
//! A normal QR encoder picks the best of eight masks for every symbol. Payloads
//! here are whitened before they arrive, so every mask scores about the same and
//! one fixed mask is enough. That lets everything except the data bits be worked
//! out once per version: function patterns, format bits, the zigzag order and the
//! mask are all baked into a template.

use crate::gf::{mul_table, reed_solomon_generator};

/// Error correction codewords per block at level L, indexed by version.
const ECC_PER_BLOCK_L: [u8; 41] = [
    0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30,
    30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
];

/// Number of error correction blocks at level L, indexed by version.
const BLOCKS_L: [u8; 41] = [
    0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14,
    15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
];

/// Mask 0 is a checkerboard, which keeps long runs apart for whitened data.
const MASK: u32 = 0;

/// Format bits for level L.
const LEVEL_L_BITS: u32 = 1;

pub const fn side(version: usize) -> usize {
    version * 4 + 17
}

/// Modules left for codewords once all function patterns are removed.
const fn raw_data_modules(version: usize) -> usize {
    let mut result = (16 * version + 128) * version + 64;
    if version >= 2 {
        let align = version / 7 + 2;
        result -= (25 * align - 10) * align - 55;
        if version >= 7 {
            result -= 36;
        }
    }
    result
}

/// Largest byte-mode payload that fits a version at level L.
pub const fn capacity(version: usize) -> usize {
    let total = raw_data_modules(version) / 8;
    let data = total - ECC_PER_BLOCK_L[version] as usize * BLOCKS_L[version] as usize;
    // 4 mode bits plus an 8 or 16 bit length.
    let overhead_bits = if version < 10 { 12 } else { 20 };
    (data * 8 - overhead_bits) / 8
}

fn alignment_positions(version: usize) -> Vec<usize> {
    if version == 1 {
        return Vec::new();
    }
    let count = version / 7 + 2;
    let step = (version * 8 + count * 3 + 5) / (count * 4 - 4) * 2;
    let mut positions: Vec<usize> = (0..count - 1)
        .map(|i| side(version) - 7 - i * step)
        .collect();
    positions.push(6);
    positions.reverse();
    positions
}

/// Everything about a version that does not depend on the payload.
pub struct Template {
    version: usize,
    size: usize,
    /// One byte per module, 1 = dark. Data modules hold the bare mask bit.
    base: Vec<u8>,
    /// Module index for each codeword bit, in placement order.
    order: Vec<u32>,
    generator: Vec<u8>,
    data_codewords: usize,
    /// Interleaved position of every data codeword.
    data_slots: Vec<u32>,
    scratch: Vec<u8>,
    interleaved: Vec<u8>,
}

impl Template {
    pub fn new(version: usize) -> Template {
        let size = side(version);
        let mut base = vec![0u8; size * size];
        let mut reserved = vec![false; size * size];
        let mut set = |x: usize, y: usize, dark: bool| {
            base[y * size + x] = dark as u8;
            reserved[y * size + x] = true;
        };

        // Timing patterns.
        for i in 0..size {
            set(6, i, i % 2 == 0);
            set(i, 6, i % 2 == 0);
        }

        // Finder patterns with their separators.
        for (cx, cy) in [(3i32, 3i32), (size as i32 - 4, 3), (3, size as i32 - 4)] {
            for dy in -4i32..=4 {
                for dx in -4i32..=4 {
                    let (x, y) = (cx + dx, cy + dy);
                    if x >= 0 && y >= 0 && x < size as i32 && y < size as i32 {
                        let ring = dx.abs().max(dy.abs());
                        set(x as usize, y as usize, ring != 2 && ring != 4);
                    }
                }
            }
        }

        // Alignment patterns, skipping the three finder corners.
        let positions = alignment_positions(version);
        let last = positions.len().saturating_sub(1);
        for (i, &cx) in positions.iter().enumerate() {
            for (j, &cy) in positions.iter().enumerate() {
                if (i == 0 && j == 0) || (i == 0 && j == last) || (i == last && j == 0) {
                    continue;
                }
                for dy in -2i32..=2 {
                    for dx in -2i32..=2 {
                        let dark = dx.abs().max(dy.abs()) != 1;
                        set((cx as i32 + dx) as usize, (cy as i32 + dy) as usize, dark);
                    }
                }
            }
        }

        // Format information (level and mask), protected by a BCH code.
        let format = LEVEL_L_BITS << 3 | MASK;
        let mut rem = format;
        for _ in 0..10 {
            rem = (rem << 1) ^ ((rem >> 9) * 0x537);
        }
        let bits = (format << 10 | rem) ^ 0x5412;
        let bit = |i: usize| bits >> i & 1 != 0;
        for i in 0..6 {
            set(8, i, bit(i));
        }
        set(8, 7, bit(6));
        set(8, 8, bit(7));
        set(7, 8, bit(8));
        for i in 9..15 {
            set(14 - i, 8, bit(i));
        }
        for i in 0..8 {
            set(size - 1 - i, 8, bit(i));
        }
        for i in 8..15 {
            set(8, size - 15 + i, bit(i));
        }
        set(8, size - 8, true);

        // Version information.
        if version >= 7 {
            let mut rem = version as u32;
            for _ in 0..12 {
                rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
            }
            let bits = (version as u32) << 12 | rem;
            for i in 0..18 {
                let dark = bits >> i & 1 != 0;
                let (a, b) = (size - 11 + i % 3, i / 3);
                set(a, b, dark);
                set(b, a, dark);
            }
        }

        // Zigzag order of the data modules, with the mask applied up front.
        let mut order = Vec::with_capacity(raw_data_modules(version));
        let mut right = size as i32 - 1;
        while right >= 1 {
            if right == 6 {
                right = 5;
            }
            for vert in 0..size {
                for j in 0..2 {
                    let x = (right - j) as usize;
                    let upward = (right + 1) & 2 == 0;
                    let y = if upward { size - 1 - vert } else { vert };
                    let index = y * size + x;
                    if !reserved[index] {
                        order.push(index as u32);
                        base[index] = ((x + y) % 2 == 0) as u8;
                    }
                }
            }
            right -= 2;
        }

        let total = raw_data_modules(version) / 8;
        let blocks = BLOCKS_L[version] as usize;
        let ecc = ECC_PER_BLOCK_L[version] as usize;
        let data_codewords = total - ecc * blocks;
        let short_blocks = blocks - total % blocks;
        let short_len = total / blocks - ecc;

        let mut data_slots = Vec::with_capacity(data_codewords);
        for block in 0..blocks {
            let len = short_len + (block >= short_blocks) as usize;
            for i in 0..len {
                let slot = if i < short_len {
                    i * blocks + block
                } else {
                    short_len * blocks + block - short_blocks
                };
                data_slots.push(slot as u32);
            }
        }

        Template {
            version,
            size,
            base,
            order,
            generator: reed_solomon_generator(ecc),
            data_codewords,
            data_slots,
            scratch: vec![0; data_codewords],
            interleaved: vec![0; total],
        }
    }

    /// Paints one symbol into an RGBA canvas at the given module position.
    pub fn paint(
        &mut self,
        payload: &[u8],
        canvas: &mut [u32],
        stride: usize,
        left: usize,
        top: usize,
    ) {
        assert!(payload.len() <= capacity(self.version));
        self.fill_data_codewords(payload);
        self.interleave();

        const DARK: u32 = 0xFF00_0000;
        const LIGHT: u32 = 0xFFFF_FFFF;
        for y in 0..self.size {
            let row = &self.base[y * self.size..(y + 1) * self.size];
            let out = &mut canvas[(top + y) * stride + left..][..self.size];
            for (pixel, &dark) in out.iter_mut().zip(row) {
                *pixel = if dark != 0 { DARK } else { LIGHT };
            }
        }
        for (byte, slots) in self.interleaved.iter().zip(self.order.chunks_exact(8)) {
            for (i, &slot) in slots.iter().enumerate() {
                if byte >> (7 - i) & 1 != 0 {
                    let (x, y) = (slot as usize % self.size, slot as usize / self.size);
                    // Flips only the colour channels, alpha stays opaque.
                    canvas[(top + y) * stride + left + x] ^= 0x00FF_FFFF;
                }
            }
        }
    }

    /// Mode, length, payload, terminator and padding.
    fn fill_data_codewords(&mut self, payload: &[u8]) {
        let out = &mut self.scratch;
        let len = payload.len();
        // Everything after the header is shifted by a nibble: 0100, then the length.
        let mut carry: u8;
        let mut at;
        if self.version < 10 {
            out[0] = 0x40 | (len >> 4) as u8;
            carry = (len as u8) << 4;
            at = 1;
        } else {
            out[0] = 0x40 | (len >> 12) as u8;
            out[1] = (len >> 4) as u8;
            carry = (len as u8) << 4;
            at = 2;
        }
        for &byte in payload {
            out[at] = carry | byte >> 4;
            carry = byte << 4;
            at += 1;
        }
        out[at] = carry;
        at += 1;
        let mut pad = 0xEC;
        for slot in out[at..self.data_codewords].iter_mut() {
            *slot = pad;
            pad ^= 0xEC ^ 0x11;
        }
    }

    /// Adds Reed-Solomon codewords per block and interleaves the result.
    fn interleave(&mut self) {
        let blocks = BLOCKS_L[self.version] as usize;
        let ecc = self.generator.len();
        let total = self.interleaved.len();
        let short_blocks = blocks - total % blocks;
        let short_len = total / blocks - ecc;

        for (&slot, &byte) in self.data_slots.iter().zip(&self.scratch) {
            self.interleaved[slot as usize] = byte;
        }

        let table = mul_table();
        let mut start = 0;
        for block in 0..blocks {
            let len = short_len + (block >= short_blocks) as usize;
            let mut rem = [0u8; 32];
            for &byte in &self.scratch[start..start + len] {
                let factor = &table[(byte ^ rem[0]) as usize];
                rem.copy_within(1..ecc, 0);
                rem[ecc - 1] = 0;
                for (r, &g) in rem[..ecc].iter_mut().zip(&self.generator) {
                    *r ^= factor[g as usize];
                }
            }
            for (i, &r) in rem[..ecc].iter().enumerate() {
                self.interleaved[self.data_codewords + i * blocks + block] = r;
            }
            start += len;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capacities_match_the_standard() {
        for (version, bytes) in [
            (1, 17),
            (9, 230),
            (10, 271),
            (16, 586),
            (24, 1171),
            (30, 1732),
            (35, 2303),
            (40, 2953),
        ] {
            assert_eq!(capacity(version), bytes, "version {version}");
        }
    }

    #[test]
    fn every_data_module_is_visited_once() {
        for version in 1..=40 {
            let template = Template::new(version);
            assert_eq!(template.order.len(), raw_data_modules(version));
            let mut seen = template.order.clone();
            seen.sort_unstable();
            seen.dedup();
            assert_eq!(seen.len(), template.order.len());
        }
    }
}
