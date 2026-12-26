//! Reading and writing of the packed format's small numbers.

/// The input is not something `pack` produced, or it asks for too much memory.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct Broken;

pub type Result<T> = std::result::Result<T, Broken>;

/// Writes seven bits per byte, lowest first.
pub fn put(out: &mut Vec<u8>, mut value: usize) {
    while value >= 128 {
        out.push(value as u8 | 128);
        value >>= 7;
    }
    out.push(value as u8);
}

/// Reads from the front of a slice and never past its end.
pub struct Reader<'a>(pub &'a [u8]);

impl<'a> Reader<'a> {
    pub fn byte(&mut self) -> Result<u8> {
        let (&first, rest) = self.0.split_first().ok_or(Broken)?;
        self.0 = rest;
        Ok(first)
    }

    pub fn number(&mut self) -> Result<usize> {
        let mut value = 0usize;
        for shift in (0..28).step_by(7) {
            let byte = self.byte()?;
            value |= ((byte & 127) as usize) << shift;
            if byte < 128 {
                return Ok(value);
            }
        }
        Err(Broken)
    }

    pub fn take(&mut self, length: usize) -> Result<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(length).ok_or(Broken)?;
        self.0 = rest;
        Ok(taken)
    }
}
