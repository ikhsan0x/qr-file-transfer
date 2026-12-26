//! Writes yes or no decisions in a fraction of a bit each, when they are
//! predictable. Every kind of decision has a context that learns how often the
//! answer is yes.
//!
//! The coder narrows down an interval of 32-bit numbers with every decision and
//! writes the leading bytes as soon as both ends agree on them.

use std::io::{Read, Result, Write};

pub mod vp8 {
    //! The names that Preflate uses. The format has nothing to do with VP8.
    pub use crate::{Context as VP8Context, Reader as VP8Reader, Writer as VP8Writer};
}

pub trait CabacWriter<C> {
    fn put(&mut self, yes: bool, context: &mut C) -> Result<()>;
    fn finish(&mut self) -> Result<()>;

    /// Writes a number up to `N` as that many times yes and then no.
    fn put_unary_encoded<const N: usize>(
        &mut self,
        number: usize,
        contexts: &mut [C; N],
    ) -> Result<()> {
        for (i, context) in contexts.iter_mut().enumerate().take(number + 1) {
            self.put(i < number, context)?;
        }
        Ok(())
    }

    /// Writes the lowest `count` bits, the highest of them first.
    fn put_n_bits<const N: usize>(
        &mut self,
        bits: u64,
        count: usize,
        contexts: &mut [C; N],
    ) -> Result<()> {
        for i in (0..count).rev() {
            self.put(bits >> i & 1 != 0, &mut contexts[i])?;
        }
        Ok(())
    }
}

pub trait CabacReader<C> {
    fn get(&mut self, context: &mut C) -> Result<bool>;

    fn get_unary_encoded<const N: usize>(&mut self, contexts: &mut [C; N]) -> Result<usize> {
        for (i, context) in contexts.iter_mut().enumerate() {
            if !self.get(context)? {
                return Ok(i);
            }
        }
        Ok(N)
    }

    fn get_n_bits<const N: usize>(&mut self, count: usize, contexts: &mut [C; N]) -> Result<u64> {
        let mut bits = 0;
        for i in (0..count).rev() {
            bits |= (self.get(&mut contexts[i])? as u64) << i;
        }
        Ok(bits)
    }
}

/// How likely yes is, as the average of a quick and a slow learner.
#[derive(Clone, Copy)]
pub struct Context {
    quick: u16,
    slow: u16,
}

impl Default for Context {
    fn default() -> Context {
        Context {
            quick: 1 << 15,
            slow: 1 << 15,
        }
    }
}

impl Context {
    /// Where to split the interval. Both parts always keep at least one number.
    fn split(&self, low: u32, high: u32) -> u32 {
        let yes = ((self.quick as u64 + self.slow as u64) / 2).clamp(32, 65_536 - 32);
        low + (((high - low) as u64 * yes) >> 16) as u32
    }

    fn learn(&mut self, yes: bool) {
        for (chance, speed) in [(&mut self.quick, 4), (&mut self.slow, 7)] {
            if yes {
                *chance += (u16::MAX - *chance) >> speed;
            } else {
                *chance -= *chance >> speed;
            }
        }
    }
}

pub struct Writer<W> {
    output: W,
    low: u32,
    high: u32,
}

impl<W: Write> Writer<W> {
    pub fn new(output: W) -> Result<Writer<W>> {
        Ok(Writer {
            output,
            low: 0,
            high: u32::MAX,
        })
    }
}

impl<W: Write> CabacWriter<Context> for Writer<W> {
    fn put(&mut self, yes: bool, context: &mut Context) -> Result<()> {
        let split = context.split(self.low, self.high);
        if yes {
            self.high = split;
        } else {
            self.low = split + 1;
        }
        context.learn(yes);
        while (self.low ^ self.high) >> 24 == 0 {
            self.output.write_all(&[(self.low >> 24) as u8])?;
            self.low <<= 8;
            self.high = self.high << 8 | 0xff;
        }
        Ok(())
    }

    /// Writes the shortest number inside the interval. The reader adds zeros.
    fn finish(&mut self) -> Result<()> {
        for bytes in 0..=4u32 {
            let step = 1u64 << (32 - 8 * bytes);
            let number = (self.low as u64).div_ceil(step) * step;
            if number <= self.high as u64 {
                return self
                    .output
                    .write_all(&(number as u32).to_be_bytes()[..bytes as usize]);
            }
        }
        unreachable!("four bytes can hold any number")
    }
}

pub struct Reader<R> {
    input: R,
    low: u32,
    high: u32,
    number: u32,
}

impl<R: Read> Reader<R> {
    pub fn new(input: R) -> Result<Reader<R>> {
        let mut reader = Reader {
            input,
            low: 0,
            high: u32::MAX,
            number: 0,
        };
        for _ in 0..4 {
            reader.shift()?;
        }
        Ok(reader)
    }

    fn shift(&mut self) -> Result<()> {
        let mut byte = [0];
        // Stays zero after the end.
        let _ = self.input.read(&mut byte)?;
        self.number = self.number << 8 | byte[0] as u32;
        Ok(())
    }
}

impl<R: Read> CabacReader<Context> for Reader<R> {
    fn get(&mut self, context: &mut Context) -> Result<bool> {
        let split = context.split(self.low, self.high);
        let yes = self.number <= split;
        if yes {
            self.high = split;
        } else {
            self.low = split + 1;
        }
        context.learn(yes);
        while (self.low ^ self.high) >> 24 == 0 {
            self.low <<= 8;
            self.high = self.high << 8 | 0xff;
            self.shift()?;
        }
        Ok(yes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_come_back_and_predictable_ones_are_cheap() {
        for period in [1, 2, 3, 97, 5_000] {
            let value = |i: usize| {
                if i.is_multiple_of(period) {
                    i * 7919 % 100_000
                } else {
                    0
                }
            };
            let mut bytes = Vec::new();
            let mut writer = Writer::new(&mut bytes).unwrap();
            let mut contexts = ([Context::default(); 32], [Context::default(); 32]);
            for i in 0..20_000 {
                let length = usize::BITS as usize - value(i).leading_zeros() as usize;
                writer.put_unary_encoded(length, &mut contexts.0).unwrap();
                writer
                    .put_n_bits(value(i) as u64, length, &mut contexts.1)
                    .unwrap();
            }
            writer.finish().unwrap();
            if period == 5_000 {
                assert!(bytes.len() < 60, "{} bytes", bytes.len());
            }

            let mut reader = Reader::new(&bytes[..]).unwrap();
            let mut contexts = ([Context::default(); 32], [Context::default(); 32]);
            for i in 0..20_000 {
                let length = reader.get_unary_encoded(&mut contexts.0).unwrap();
                assert_eq!(
                    reader.get_n_bits(length, &mut contexts.1).unwrap(),
                    value(i) as u64
                );
            }
        }
    }

    #[test]
    fn the_largest_number_fits() {
        let mut bytes = Vec::new();
        let mut writer = Writer::new(&mut bytes).unwrap();
        let mut contexts = [Context::default(); 32];
        writer.put_unary_encoded(32, &mut contexts).unwrap();
        writer
            .put_n_bits(u32::MAX as u64, 32, &mut contexts)
            .unwrap();
        writer.finish().unwrap();
        let mut reader = Reader::new(&bytes[..]).unwrap();
        let mut contexts = [Context::default(); 32];
        assert_eq!(reader.get_unary_encoded(&mut contexts).unwrap(), 32);
        assert_eq!(
            reader.get_n_bits(32, &mut contexts).unwrap(),
            u32::MAX as u64
        );
    }
}
