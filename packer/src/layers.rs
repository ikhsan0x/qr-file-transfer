//! Opens files that are already compressed, so that their contents can be
//! compressed again and better.
//!
//! Office documents, PDF, PNG, ZIP and APK files hold deflate streams. Preflate
//! unpacks such a stream and notes how the original compressor made its choices,
//! which is enough to repeat them bit by bit. Lepton does the same for JPEG
//! pictures. Anything unknown is passed on unchanged.
//!
//! The steps to put the file back together form a small program in `steps`.

use crate::bytes::{Broken, Reader, Result, put};
use crate::goal::Goal;
use crate::section;
use lepton_jpeg::{EnabledFeatures, SingleThreadPool, decode_lepton, encode_lepton};
use preflate_rs::{
    PlainText, PreflateConfig, PreflateStreamProcessor, recreate_whole_deflate_stream,
};
use std::io::Cursor;

/// Data of one kind is packed together, each kind has its own statistics.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Text = 0,
    Binary = 1,
    Pixels = 2,
}

// Steps of the program. The first three copy bytes of that kind.
const END: u8 = 3;
const DEFLATE: u8 = 4;
const JPEG: u8 = 5;
const PNG: u8 = 6;

/// A document in a ZIP inside a ZIP is as deep as real files get.
const DEEPEST: u32 = 4;
/// Memory for the coefficients of one JPEG, enough for 50 megapixels.
const JPEG_MEMORY: u64 = 160 << 20;
/// Random bytes can look like the start of a stream. Trying them all costs time.
const MAX_MISSES: u32 = 5_000;
const JPEG_MISS: u32 = 50;
/// Unpacked pixels that show whether a PNG is worth opening.
const PROBE: usize = 1 << 20;
/// Streams below this gain nothing.
const SMALLEST: usize = 64;

#[derive(Default)]
pub struct Layers {
    pub steps: Vec<u8>,
    /// What Preflate noted about each deflate stream.
    pub notes: Vec<u8>,
    pub jpeg: Vec<u8>,
    pub data: [Vec<u8>; 3],
}

fn features() -> EnabledFeatures {
    EnabledFeatures {
        max_partitions: 1,
        max_processor_threads: 1,
        max_jpeg_coefficient_bytes: JPEG_MEMORY,
        stop_reading_at_eoi: true,
        ..EnabledFeatures::compat_lepton_vector_write()
    }
}

fn kind_of(data: &[u8]) -> Kind {
    let step = (data.len() / 4096).max(1);
    let (mut seen, mut points) = (0, 0);
    for &byte in data.iter().step_by(step) {
        seen += 2;
        points += match byte {
            b'\t' | b'\n' | b'\r' | b' '..=b'~' => 2,
            // Part of a letter outside ASCII, or anything else.
            128.. => 1,
            _ => 0,
        };
    }
    if points * 100 >= seen * 85 {
        Kind::Text
    } else {
        Kind::Binary
    }
}

/// Splits a file into its layers.
pub struct Opener {
    pub layers: Layers,
    goal: Goal,
    /// How many unpacked bytes may still be added.
    room: usize,
    misses: u32,
}

/// Lengths of all parts of `Layers`, to undo an attempt.
type Mark = [usize; 6];

impl Opener {
    pub fn new(goal: Goal, room: usize) -> Opener {
        Opener {
            layers: Layers::default(),
            goal,
            room,
            misses: 0,
        }
    }

    /// Looks for streams in `data` and adds the steps that rebuild it.
    pub fn open(&mut self, data: &[u8]) {
        self.scan(data, DEEPEST);
    }

    fn mark(&self) -> Mark {
        let Layers {
            steps,
            notes,
            jpeg,
            data: [text, binary, pixels],
        } = &self.layers;
        [steps, notes, jpeg, text, binary, pixels].map(Vec::len)
    }

    fn undo(&mut self, mark: Mark) {
        let Layers {
            steps,
            notes,
            jpeg,
            data: [text, binary, pixels],
        } = &mut self.layers;
        for (part, length) in [steps, notes, jpeg, text, binary, pixels]
            .into_iter()
            .zip(mark)
        {
            part.truncate(length);
        }
    }

    fn copy(&mut self, data: &[u8], kind: Kind) {
        if !data.is_empty() {
            self.layers.steps.push(kind as u8);
            put(&mut self.layers.steps, data.len());
            self.layers.data[kind as usize].extend_from_slice(data);
        }
    }

    pub fn copy_any(&mut self, data: &[u8]) {
        self.copy(
            data,
            if data.is_empty() {
                Kind::Binary
            } else {
                kind_of(data)
            },
        );
    }

    fn scan(&mut self, data: &[u8], depth: u32) {
        let (mut from, mut at) = (0, 0);
        while depth > 0 && at + SMALLEST < data.len() && self.misses < MAX_MISSES {
            let rest = &data[at..];
            let end = match rest {
                [0xff, 0xd8, 0xff, ..] => self.jpeg(data, from, at),
                [0x89, b'P', b'N', b'G', ..] => self.png(data, from, at),
                [b'P', b'K', 3, 4, ..] => self.deflate(data, from, at + zip_header(rest), depth),
                [0x1f, 0x8b, 8, flags, ..] => {
                    self.deflate(data, from, at + gzip_header(rest, *flags), depth)
                }
                // The four headers that zlib writes, for example in PDF files.
                [0x78, 0x01 | 0x5e | 0x9c | 0xda, ..] => self.deflate(data, from, at + 2, depth),
                _ => None,
            };
            match end {
                Some(end) => (from, at) = (end, end),
                None => at += 1,
            }
        }
        self.copy_any(&data[from..]);
    }

    /// Unpacks a deflate stream. Returns its length and its contents.
    fn unpack(&mut self, stream: &[u8]) -> Option<(usize, PlainText)> {
        // With this many notes the stream would not get smaller.
        let found = analyse(stream, self.room)
            .filter(|found| found.length >= SMALLEST && found.notes.len() * 3 < found.length);
        let Some(Found {
            length,
            notes,
            plain,
        }) = found
        else {
            self.misses += 1;
            return None;
        };
        self.room = self.room.saturating_sub(plain.len());
        self.layers.steps.push(DEFLATE);
        put(&mut self.layers.steps, plain.len());
        put(&mut self.layers.steps, notes.len());
        self.layers.notes.extend_from_slice(&notes);
        Some((length, plain))
    }

    /// Opens the deflate stream at `start`, after copying the bytes before it.
    /// Returns where it ends, or changes nothing.
    fn deflate(&mut self, data: &[u8], from: usize, start: usize, depth: u32) -> Option<usize> {
        let stream = data.get(start..)?;
        let mark = self.mark();
        self.copy_any(&data[from..start]);
        let Some((length, plain)) = self.unpack(stream) else {
            self.undo(mark);
            return None;
        };
        self.scan(plain.text(), depth - 1);
        self.layers.steps.push(END);
        Some(start + length)
    }

    fn jpeg(&mut self, data: &[u8], from: usize, at: usize) -> Option<usize> {
        let mut input = Cursor::new(&data[at..]);
        let mut packed = Vec::new();
        let mut encode = |features: &EnabledFeatures| {
            packed.clear();
            input.set_position(0);
            let mut output = Cursor::new(&mut packed);
            let threads = SingleThreadPool::default();
            encode_lepton(&mut input, &mut output, features, &threads).is_ok()
        };
        // Some pictures end in an unusual way. That can only be handled when
        // everything up to the end of the data belongs to the picture.
        let loose = EnabledFeatures {
            stop_reading_at_eoi: false,
            ..features()
        };
        if !encode(&features()) && !(at == 0 && encode(&loose)) {
            self.misses += JPEG_MISS;
            return None;
        }
        let length = input.position() as usize;
        if packed.len() >= length {
            return None;
        }
        self.copy_any(&data[from..at]);
        self.layers.steps.push(JPEG);
        put(&mut self.layers.steps, packed.len());
        self.layers.jpeg.extend_from_slice(&packed);
        Some(at + length)
    }

    /// A photo that is stored as PNG gets only a little smaller and takes long.
    /// The first rows of the picture are enough to tell.
    fn is_worth_opening(&self, pixels: &[u8]) -> bool {
        let Some(found) = analyse(pixels, PROBE).filter(|_| !self.goal.is_must()) else {
            return true;
        };
        let packed = section::estimate(found.plain.text());
        Goal::is_faster(found.length, found.notes.len() + packed, packed)
    }

    /// The pixels of a PNG are one deflate stream that is cut into chunks.
    fn png(&mut self, data: &[u8], from: usize, at: usize) -> Option<usize> {
        let (mut next, mut first, mut stream) = (at + 8, None, Vec::new());
        // Runs of equally long chunks.
        let mut runs: Vec<(usize, usize)> = Vec::new();
        while let Some(head) = data.get(next..next + 8) {
            let length = u32::from_be_bytes(head[..4].try_into().unwrap()) as usize;
            if &head[4..] == b"IDAT" {
                let body = data.get(next + 8..next + 8 + length)?;
                if data.get(next + 8 + length..next + 12 + length)? != chunk_check(body) {
                    return None;
                }
                first.get_or_insert(next);
                stream.extend_from_slice(body);
                match runs.last_mut() {
                    Some((size, count)) if *size == length => *count += 1,
                    _ => runs.push((length, 1)),
                }
            } else if first.is_some() {
                break;
            }
            next = next.checked_add(length)?.checked_add(12)?;
        }
        let first = first?;
        if stream.len() < SMALLEST {
            return None;
        }
        if !self.is_worth_opening(&stream[2..]) {
            return None;
        }
        let mark = self.mark();
        self.copy_any(&data[from..first]);
        self.layers.steps.push(PNG);
        put(&mut self.layers.steps, runs.len());
        for (size, count) in runs {
            put(&mut self.layers.steps, size);
            put(&mut self.layers.steps, count);
        }
        self.copy(&stream[..2], Kind::Binary);
        let Some((length, pixels)) = self.unpack(&stream[2..]) else {
            self.undo(mark);
            return None;
        };
        self.copy(pixels.text(), Kind::Pixels);
        self.layers.steps.push(END);
        self.copy(&stream[2 + length..], Kind::Binary);
        self.layers.steps.push(END);
        Some(next)
    }
}

/// A deflate stream, or the start of one.
struct Found {
    length: usize,
    notes: Vec<u8>,
    plain: PlainText,
}

/// Stops before the unpacked data gets larger than `limit`.
fn analyse(stream: &[u8], limit: usize) -> Option<Found> {
    let mut processor = PreflateStreamProcessor::new(&PreflateConfig {
        plain_text_limit: limit,
        // The caller of `pack` compares the whole file afterwards.
        verify_compression: false,
        ..PreflateConfig::default()
    });
    let found = processor.decompress(stream).ok()?;
    Some(Found {
        length: found.compressed_size,
        notes: found.corrections,
        plain: processor.detach_plain_text(),
    })
}

/// Bytes before the data of a ZIP entry. Entries that are stored or encrypted
/// lead to an attempt that fails at once.
fn zip_header(entry: &[u8]) -> usize {
    let number = |at: usize| u16::from_le_bytes([entry[at], entry[at + 1]]) as usize;
    30 + number(26) + number(28)
}

/// Bytes before the data of a gzip file, which can start with a file name.
fn gzip_header(file: &[u8], flags: u8) -> usize {
    let name = flags & 8 != 0;
    10 + if name {
        file[10..].iter().take_while(|&&byte| byte != 0).count() + 1
    } else {
        0
    }
}

/// The checksum at the end of an IDAT chunk.
fn chunk_check(body: &[u8]) -> [u8; 4] {
    let mut crc = !0u32;
    for &byte in b"IDAT".iter().chain(body) {
        crc = CRC[((crc ^ byte as u32) & 0xff) as usize] ^ (crc >> 8);
    }
    (!crc).to_be_bytes()
}

const CRC: [u32; 256] = {
    let mut table = [0; 256];
    let mut i = 0;
    while i < 256 {
        let mut value = i as u32;
        let mut bit = 0;
        while bit < 8 {
            value = if value & 1 != 0 {
                0xEDB8_8320 ^ (value >> 1)
            } else {
                value >> 1
            };
            bit += 1;
        }
        table[i] = value;
        i += 1;
    }
    table
};

/// Runs the steps and returns the file.
pub fn close(mut layers: Layers, length: usize) -> Result<Vec<u8>> {
    // Nothing was opened, so the file is there already.
    if let [kind @ 0..3, rest @ ..] = &layers.steps[..] {
        let kind = *kind as usize;
        if Reader(rest).number() == Ok(length) && layers.data[kind].len() == length {
            return Ok(std::mem::take(&mut layers.data[kind]));
        }
    }
    let mut closer = Closer {
        steps: Reader(&layers.steps),
        notes: Reader(&layers.notes),
        jpeg: Reader(&layers.jpeg),
        data: layers.data.each_ref().map(|data| Reader(data)),
    };
    let mut file = Vec::with_capacity(length);
    closer.run(&mut file, 0)?;
    if file.len() == length {
        Ok(file)
    } else {
        Err(Broken)
    }
}

struct Closer<'a> {
    steps: Reader<'a>,
    notes: Reader<'a>,
    jpeg: Reader<'a>,
    data: [Reader<'a>; 3],
}

impl Closer<'_> {
    /// Adds to `out` until the end of this layer.
    fn run(&mut self, out: &mut Vec<u8>, depth: u32) -> Result<()> {
        // A PNG adds a layer of its own around its deflate stream.
        if depth > DEEPEST + 1 {
            return Err(Broken);
        }
        loop {
            if depth == 0 && self.steps.0.is_empty() {
                return Ok(());
            }
            match self.steps.byte()? {
                kind @ 0..3 => {
                    let length = self.steps.number()?;
                    out.extend_from_slice(self.data[kind as usize].take(length)?);
                }
                END if depth > 0 => return Ok(()),
                DEFLATE => self.deflate(out, depth)?,
                JPEG => {
                    let length = self.steps.number()?;
                    let mut packed = Cursor::new(self.jpeg.take(length)?);
                    decode_lepton(&mut packed, out, &features(), &SingleThreadPool::default())
                        .map_err(|_| Broken)?;
                }
                PNG => self.png(out, depth)?,
                _ => return Err(Broken),
            }
        }
    }

    fn deflate(&mut self, out: &mut Vec<u8>, depth: u32) -> Result<()> {
        let length = self.steps.number()?;
        let notes = self.steps.number()?;
        let notes = self.notes.take(notes)?;
        let mut plain = Vec::new();
        self.run(&mut plain, depth + 1)?;
        if plain.len() != length {
            return Err(Broken);
        }
        out.extend(recreate_whole_deflate_stream(&plain, notes).map_err(|_| Broken)?);
        Ok(())
    }

    fn png(&mut self, out: &mut Vec<u8>, depth: u32) -> Result<()> {
        let count = self.steps.number()?;
        let runs = (0..count)
            .map(|_| Ok((self.steps.number()?, self.steps.number()?)))
            .collect::<Result<Vec<_>>>()?;
        let mut stream = Vec::new();
        self.run(&mut stream, depth + 1)?;
        let mut stream = Reader(&stream);
        for (size, count) in runs {
            for _ in 0..count {
                let body = stream.take(size)?;
                out.extend_from_slice(&(size as u32).to_be_bytes());
                out.extend_from_slice(b"IDAT");
                out.extend_from_slice(body);
                out.extend_from_slice(&chunk_check(body));
            }
        }
        if stream.0.is_empty() {
            Ok(())
        } else {
            Err(Broken)
        }
    }
}
