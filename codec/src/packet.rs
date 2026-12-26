//! The bytes inside one QR code.
//!
//! ```text
//! 0      magic and protocol version
//! 1      grid: columns-1 (2 bits), rows-1 (2 bits), cell index (4 bits)
//! 2..6   transfer id, big endian
//! 6..9   container length in bytes, big endian
//! 9..12  first encoding symbol id (ESI), big endian
//! 12..16 CRC-32 of bytes 0..12 and the payload
//! 16..   1 to 5 consecutive RaptorQ symbols, whitened
//! ```
//!
//! Every packet can be read on its own, so a receiver may start, stop and come
//! back at any moment.

use std::sync::OnceLock;

pub const MAGIC: u8 = 0xF1;
pub const HEADER: usize = 16;

/// Bytes per RaptorQ symbol. It is the same at every density, so symbols that
/// were collected at one speed setting stay useful after the sender changes it.
pub const SYMBOL: usize = 568;

fn crc_table() -> &'static [u32; 256] {
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table = [0u32; 256];
        for (i, cell) in table.iter_mut().enumerate() {
            let mut c = i as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 {
                    0xEDB8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
            *cell = c;
        }
        table
    })
}

/// CRC-32 (IEEE) over several slices.
pub fn crc32(parts: &[&[u8]]) -> u32 {
    let table = crc_table();
    let mut crc = !0u32;
    for part in parts {
        for &byte in *part {
            crc = table[((crc ^ byte as u32) & 0xFF) as usize] ^ (crc >> 8);
        }
    }
    !crc
}

/// XORs a xorshift stream seeded by the ESI. Runs of equal bytes would otherwise
/// draw large flat areas that are hard to scan with a fixed mask.
pub fn whiten(esi: u32, data: &mut [u8]) {
    let mut state = esi.wrapping_mul(0x9E37_79B9) ^ 0xA5A5_5A5A;
    if state == 0 {
        state = 1;
    }
    for chunk in data.chunks_mut(4) {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        for (byte, key) in chunk.iter_mut().zip(state.to_le_bytes()) {
            *byte ^= key;
        }
    }
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct Header {
    pub grid: u8,
    pub transfer_id: u32,
    pub length: u32,
    pub esi: u32,
}

/// Completes a packet whose payload is already in place after the header.
pub fn seal(packet: &mut [u8], header: Header) {
    let (head, payload) = packet.split_at_mut(HEADER);
    head[0] = MAGIC;
    head[1] = header.grid;
    head[2..6].copy_from_slice(&header.transfer_id.to_be_bytes());
    head[6..9].copy_from_slice(&header.length.to_be_bytes()[1..]);
    head[9..12].copy_from_slice(&header.esi.to_be_bytes()[1..]);
    whiten(header.esi, payload);
    let crc = crc32(&[&head[..12], payload]);
    head[12..].copy_from_slice(&crc.to_be_bytes());
}

/// Checks a packet and removes the whitening. Returns `None` for foreign or
/// damaged data.
pub fn open(packet: &mut [u8]) -> Option<Header> {
    if packet.len() < HEADER + SYMBOL || (packet.len() - HEADER) % SYMBOL != 0 {
        return None;
    }
    let (head, payload) = packet.split_at_mut(HEADER);
    if head[0] != MAGIC {
        return None;
    }
    let word = |at: usize| u32::from_be_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
    if crc32(&[&head[..12], payload]) != word(12) {
        return None;
    }
    let header = Header {
        grid: head[1],
        transfer_id: word(2),
        length: word(5) & 0xFF_FFFF,
        esi: word(8) & 0xFF_FFFF,
    };
    whiten(header.esi, payload);
    Some(header)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_matches_the_reference_value() {
        assert_eq!(crc32(&[b"1234", b"56789"]), 0xCBF4_3926);
    }

    #[test]
    fn packets_survive_a_round_trip_and_reject_damage() {
        let header = Header {
            grid: 0x15,
            transfer_id: 0xDEAD_BEEF,
            length: 10_485_760,
            esi: 0xAB_CDEF,
        };
        let mut packet = vec![0u8; HEADER + 2 * SYMBOL];
        for (i, byte) in packet[HEADER..].iter_mut().enumerate() {
            *byte = (i * 7) as u8;
        }
        let payload = packet[HEADER..].to_vec();
        seal(&mut packet, header);
        assert_ne!(&packet[HEADER..], &payload[..]);

        for at in [0, 1, 5, 9, 14, HEADER, packet.len() - 1] {
            let mut damaged = packet.clone();
            damaged[at] ^= 0x10;
            assert_eq!(open(&mut damaged), None, "byte {at}");
        }
        assert_eq!(open(&mut packet), Some(header));
        assert_eq!(&packet[HEADER..], &payload[..]);
    }
}
