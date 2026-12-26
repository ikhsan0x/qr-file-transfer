//! Data for the tests.

use flate2::{
    Compression,
    write::{DeflateEncoder, ZlibEncoder},
};
use std::io::Write;

/// Generated with ImageMagick.
pub const JPEG: &[u8] = include_bytes!("sample.jpg");

/// Bytes that do not compress.
pub fn noise(length: usize, seed: u32) -> Vec<u8> {
    let mut state = seed.wrapping_mul(0x9E37_79B9) | 1;
    (0..length)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as u8
        })
        .collect()
}

/// Something like a log file.
pub fn text(length: usize) -> Vec<u8> {
    let mut text = Vec::new();
    for (i, byte) in noise(length / 20, 9).into_iter().enumerate() {
        text.extend_from_slice(format!("{i:06} suhu ruang {byte}, pintu tertutup\n").as_bytes());
    }
    text.truncate(length);
    text
}

/// A picture with soft gradients and a little noise. `chunk` is the size of its parts.
pub fn png(width: usize, height: usize, chunk: usize) -> Vec<u8> {
    let grain = noise(width * height, 11);
    let mut pixels = Vec::new();
    for y in 0..height {
        pixels.push(1);
        for x in 0..width {
            let curve = ((x * x / 90 + y * y / 70) % 9 < 2) as u8;
            pixels.extend([curve, 1, curve + (grain[y * width + x] < 2) as u8]);
        }
    }
    let mut stream = ZlibEncoder::new(Vec::new(), Compression::new(6));
    stream.write_all(&pixels).unwrap();
    let mut file = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut add = |name: &[u8; 4], body: &[u8]| {
        let mut crc = flate2::Crc::new();
        crc.update(name);
        crc.update(body);
        file.extend((body.len() as u32).to_be_bytes());
        file.extend_from_slice(name);
        file.extend_from_slice(body);
        file.extend(crc.sum().to_be_bytes());
    };
    let [w, h] = [width, height].map(|side| (side as u32).to_be_bytes());
    add(b"IHDR", &[&w[..], &h, &[8, 2, 0, 0, 0]].concat());
    for body in stream.finish().unwrap().chunks(chunk) {
        add(b"IDAT", body);
    }
    add(b"IEND", &[]);
    file
}

/// The start of a ZIP file, which is all that matters here. Level 0 stores.
pub fn archive(files: &[(&[u8], u32)]) -> Vec<u8> {
    let mut archive = Vec::new();
    for &(file, level) in files {
        let mut body = DeflateEncoder::new(Vec::new(), Compression::new(level));
        body.write_all(file).unwrap();
        let body = if level > 0 {
            body.finish().unwrap()
        } else {
            file.to_vec()
        };
        archive.extend(b"PK\x03\x04\x14\0\0\0");
        archive.extend(if level > 0 { [8, 0] } else { [0, 0] });
        archive.extend([0; 8]);
        archive.extend((body.len() as u32).to_le_bytes());
        archive.extend((file.len() as u32).to_le_bytes());
        archive.extend([8, 0, 0, 0]);
        archive.extend(b"name.bin");
        archive.extend(body);
    }
    archive
}
