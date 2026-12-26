//! Prepares a grayscale camera picture for the QR reader.
//!
//! The reader decides between black and white by comparing pixels with their
//! wider surroundings, and it looks at single pixels. When modules are only
//! three pixels wide, blur lets a black module between white ones look gray and
//! noise tips it over. This filter averages the pixel with its direct neighbours
//! against noise, then pushes it away from a ring about one module further out
//! against blur.

/// Filters `width` x `height` pixels. `radius` is the distance to the ring in
/// pixels. The outermost `radius` pixels are copied unchanged.
pub fn sharpen(input: &[u8], output: &mut [u8], width: usize, height: usize, radius: usize) {
    assert!(input.len() >= width * height && output.len() >= width * height);
    output[..width * height].copy_from_slice(&input[..width * height]);
    let r = radius.max(1);
    // Corners of the ring sit on the diagonal at about the same distance.
    let d = (r * 5).div_ceil(7).min(r);
    if width <= 2 * r || height <= 2 * r {
        return;
    }
    let len = width - 2 * r;
    for y in r..height - r {
        let row = |dy: isize, dx: isize| {
            let start = (y as isize + dy) * width as isize + r as isize + dx;
            &input[start as usize..][..len]
        };
        let (r, d) = (r as isize, d as isize);
        let center = [
            row(-1, -1),
            row(-1, 0),
            row(-1, 1),
            row(0, -1),
            row(0, 0),
            row(0, 1),
            row(1, -1),
            row(1, 0),
            row(1, 1),
        ];
        let ring = [
            row(-r, 0),
            row(r, 0),
            row(0, -r),
            row(0, r),
            row(-d, -d),
            row(-d, d),
            row(d, -d),
            row(d, d),
        ];
        let out = &mut output[y * width + r as usize..][..len];
        // Written as one loop over fixed arrays so that it compiles to SIMD.
        for x in 0..len {
            let c = |i: usize| center[i][x] as i16;
            let corners = c(0) + c(2) + c(6) + c(8);
            let edges = c(1) + c(3) + c(5) + c(7);
            let smooth = corners + 2 * edges + 4 * c(4);
            let around: i16 = ring[0][x] as i16
                + ring[1][x] as i16
                + ring[2][x] as i16
                + ring[3][x] as i16
                + ring[4][x] as i16
                + ring[5][x] as i16
                + ring[6][x] as i16
                + ring[7][x] as i16;
            // smooth is 16 times the pixel, around 8 times: 1.75 * pixel - 0.75 * ring.
            let value = (7 * (smooth >> 2) - 3 * (around >> 1)) >> 4;
            out[x] = value.clamp(0, 255) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::sharpen;

    #[test]
    fn faint_modules_gain_contrast_and_flat_areas_stay_flat() {
        // Left half flat, right half with blurred stripes three pixels wide.
        let (width, height) = (80, 20);
        let stripes = [90, 80, 80, 90, 100, 100];
        let input: Vec<u8> = (0..width * height)
            .map(|i| {
                if i % width < 40 {
                    90
                } else {
                    stripes[i % width % 6]
                }
            })
            .collect();
        let mut output = vec![0; input.len()];
        sharpen(&input, &mut output, width, height, 3);
        let row = &output[10 * width..11 * width];
        assert!(row[5..35].iter().all(|&v| v == 90), "{row:?}");
        let (low, high) = (
            row[50..70].iter().min().unwrap(),
            row[50..70].iter().max().unwrap(),
        );
        assert!(high - low >= 30, "{row:?}");
    }

    #[test]
    fn tiny_pictures_are_copied() {
        let input = [1, 2, 3, 4];
        let mut output = [0; 4];
        sharpen(&input, &mut output, 2, 2, 3);
        assert_eq!(output, input);
    }
}
