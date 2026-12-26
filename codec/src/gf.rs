//! GF(256) arithmetic with the QR Code polynomial 0x11D.

use std::sync::OnceLock;

fn mul_slow(x: u8, y: u8) -> u8 {
    let mut z = 0u32;
    for i in (0..8).rev() {
        z = (z << 1) ^ ((z >> 7) * 0x11D);
        z ^= (y as u32 >> i & 1) * x as u32;
    }
    z as u8
}

/// Full multiplication table, 64 KiB.
pub fn mul_table() -> &'static [[u8; 256]; 256] {
    static TABLE: OnceLock<Box<[[u8; 256]; 256]>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut table = Box::new([[0u8; 256]; 256]);
        for (x, row) in table.iter_mut().enumerate() {
            for (y, cell) in row.iter_mut().enumerate() {
                *cell = mul_slow(x as u8, y as u8);
            }
        }
        table
    })
}

/// Coefficients of the Reed-Solomon generator polynomial, highest power first
/// and without the leading 1.
pub fn reed_solomon_generator(degree: usize) -> Vec<u8> {
    let mut poly = vec![0u8; degree];
    poly[degree - 1] = 1;
    let mut root = 1u8;
    for _ in 0..degree {
        for j in 0..degree {
            poly[j] = mul_slow(poly[j], root);
            if j + 1 < degree {
                poly[j] ^= poly[j + 1];
            }
        }
        root = mul_slow(root, 2);
    }
    poly
}
