//! Makes files smaller before they are sent, and restores them afterwards.
//!
//! `layers` opens files that are already compressed inside, `section` packs what
//! comes out. `src/lib/packer/packer.ts` is the only caller. It runs `unpack` on
//! the sending device too and compares, so a file that does not survive the round
//! trip is never sent this way.

#![allow(clippy::missing_safety_doc)]

mod bytes;
mod goal;
mod layers;
mod repeats;
#[cfg(test)]
mod samples;
mod section;

use bytes::{Broken, Reader, Result, put};
pub use goal::Goal;
use layers::{Layers, Opener, close};
use section::Section;
use std::alloc::{Layout, alloc, dealloc};
use std::slice;

/// Changes whenever old receivers could not read the result.
const FORMAT: u8 = 1;

/// Unpacked data that may be held at once, on top of the file itself. Archives and
/// pictures can unpack to a hundred times their size. What does not fit stays as it is.
const ROOM: usize = 64 << 20;

/// PPMd makes this many bytes in less than two seconds.
const QUICK: usize = 3 << 19;

/// Packs a file, or returns nothing when that would not save time.
pub fn pack(file: impl AsRef<[u8]>, goal: Goal) -> Option<Vec<u8>> {
    let length = file.as_ref().len();
    let mut opener = Opener::new(goal, ROOM);
    opener.open(file.as_ref());
    drop(file);
    let Layers {
        steps,
        notes,
        jpeg,
        data,
    } = opener.layers;

    let mut sections = vec![Section::new(&steps), Section::new(&notes)];
    // Every kind of data is freed before the next one is prepared.
    sections.extend(data.into_iter().map(|part| Section::new(&part)));
    let sizes = |ppmd: bool| -> usize {
        sections
            .iter()
            .filter(|section| section.uses_ppmd() == ppmd)
            .map(|section| section.estimate)
            .sum()
    };
    let size = jpeg.len() + sizes(false) + sizes(true);
    // A sample says too little about text, so small results are simply tried.
    let quick = sizes(true) < QUICK && !goal.is_must();
    if !quick && !goal.allows(size, sizes(true)) {
        return None;
    }

    let mut out = Vec::with_capacity(size + size / 8);
    out.push(FORMAT);
    put(&mut out, length);
    put(&mut out, jpeg.len());
    out.extend_from_slice(&jpeg);
    drop(jpeg);
    let mut by_ppmd = 0;
    for section in sections {
        by_ppmd += section.write(&mut out);
    }
    goal.allows(out.len(), by_ppmd).then_some(out)
}

/// `length` is the announced size of the file. Nothing larger is ever produced.
pub fn unpack(packed: impl AsRef<[u8]>, length: usize) -> Result<Vec<u8>> {
    let mut input = Reader(packed.as_ref());
    if input.byte()? != FORMAT || input.number()? != length {
        return Err(Broken);
    }
    // The unpacked data, the file's own bytes and some megabytes of steps and notes.
    let mut room = length + ROOM + (16 << 20);
    let jpeg = input.number()?;
    let jpeg = input.take(jpeg)?.to_vec();
    let steps = section::read(&mut input, &mut room)?;
    let notes = section::read(&mut input, &mut room)?;
    let data = [
        section::read(&mut input, &mut room)?,
        section::read(&mut input, &mut room)?,
        section::read(&mut input, &mut room)?,
    ];
    drop(packed);
    close(
        Layers {
            steps,
            notes,
            jpeg,
            data,
        },
        length,
    )
}

fn layout(len: usize) -> Layout {
    Layout::from_size_align(len.max(1), 16).unwrap()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mem_alloc(len: usize) -> *mut u8 {
    unsafe { alloc(layout(len)) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn mem_free(ptr: *mut u8, len: usize) {
    unsafe { dealloc(ptr, layout(len)) }
}

/// Memory that JavaScript got from `mem_alloc` and filled. Freed when dropped.
struct Input(*mut u8, usize);

impl AsRef<[u8]> for Input {
    fn as_ref(&self) -> &[u8] {
        unsafe { slice::from_raw_parts(self.0, self.1) }
    }
}

impl Drop for Input {
    fn drop(&mut self) {
        unsafe { mem_free(self.0, self.1) }
    }
}

/// Hands a result to JavaScript, which reads the length from `out_len`. It is
/// never freed, the caller drops the whole instance.
fn hand_over(result: Option<Vec<u8>>, out_len: *mut u32) -> *const u8 {
    let Some(result) = result else {
        return std::ptr::null();
    };
    unsafe { *out_len = result.len() as u32 };
    result.leak().as_ptr()
}

/// Takes over `file`. Returns null when packing is not worth it.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn file_pack(
    file: *mut u8,
    len: usize,
    rival: usize,
    limit: usize,
    out_len: *mut u32,
) -> *const u8 {
    hand_over(pack(Input(file, len), Goal { rival, limit }), out_len)
}

/// Takes over `packed`. Returns null when it is damaged.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn file_unpack(
    packed: *mut u8,
    len: usize,
    length: usize,
    out_len: *mut u32,
) -> *const u8 {
    hand_over(unpack(Input(packed, len), length).ok(), out_len)
}

#[cfg(test)]
mod tests {
    use super::*;
    use samples::{JPEG, archive, noise, png, text};

    const GOAL: Goal = Goal {
        rival: usize::MAX / 8,
        limit: usize::MAX / 4,
    };

    /// Packs, unpacks, compares and returns the size.
    fn round_trip(file: &[u8]) -> usize {
        let packed = pack(file, GOAL).unwrap();
        assert!(unpack(&packed, file.len()) == Ok(file.to_vec()));
        packed.len()
    }

    #[test]
    fn any_file_survives() {
        for file in [
            vec![],
            vec![0],
            noise(70_000, 1),
            text(70_000),
            JPEG[..900].to_vec(),
        ] {
            assert!(round_trip(&file) <= file.len() + 30);
        }
    }

    #[test]
    fn pictures_shrink() {
        assert!(round_trip(JPEG) < JPEG.len() * 85 / 100);
        // Bytes after the picture, and a second picture as in photos of new phones.
        round_trip(&[JPEG, &noise(3_000, 2), JPEG, b"end"].concat());
        round_trip(&JPEG[..JPEG.len() - 300]);
        let picture = png(400, 300, 8_192);
        assert!(round_trip(&picture) < picture.len() * 85 / 100);
        assert!(round_trip(&png(400, 300, 100)) < picture.len());
    }

    #[test]
    fn documents_shrink() {
        for level in [1, 6, 9] {
            let words = text(300_000);
            let document = archive(&[(&words, level), (JPEG, 0), (&png(200, 100, 500), 0)]);
            assert!(
                round_trip(&document) < document.len() * 70 / 100,
                "level {level}"
            );
            // An archive of archives.
            let outer = archive(&[(&document, level), (&document, 0)]);
            assert!(round_trip(&outer) < document.len(), "level {level}");
        }
    }

    #[test]
    fn a_wrong_checksum_in_a_picture_is_kept() {
        let mut picture = png(100, 100, 1_000);
        let at = picture.windows(4).position(|name| name == b"IDAT").unwrap();
        picture[at + 4 + 1_000] ^= 1;
        round_trip(&picture);
    }

    #[test]
    fn packing_that_does_not_help_is_refused() {
        let file = noise(200_000, 5);
        assert!(
            pack(
                &file,
                Goal {
                    rival: file.len(),
                    limit: 1 << 20
                }
            )
            .is_none()
        );
        assert!(
            pack(
                &file,
                Goal {
                    rival: file.len(),
                    limit: 100_000
                }
            )
            .is_none()
        );
        let words = text(200_000);
        assert!(
            pack(
                &words,
                Goal {
                    rival: words.len() / 4,
                    limit: 1 << 20
                }
            )
            .is_some()
        );
    }

    #[test]
    fn damaged_data_never_grows() {
        let file = archive(&[(&text(30_000), 6), (JPEG, 0)]);
        let packed = pack(&file, GOAL).unwrap();
        assert_eq!(unpack(&packed, file.len() - 1), Err(Broken));
        assert_eq!(unpack(&packed[..packed.len() - 1], file.len()), Err(Broken));
        std::panic::set_hook(Box::new(|_| {}));
        for (i, step) in noise(400, 6).into_iter().enumerate() {
            let mut damaged = packed.clone();
            damaged[(i * 7 + step as usize * 31) % packed.len()] ^= 1 << (i & 7);
            // In the browser a panic ends the instance, which counts as damage too.
            let length = file.len();
            if let Ok(Ok(result)) = std::panic::catch_unwind(move || unpack(damaged, length)) {
                assert_eq!(result.len(), length);
            }
        }
    }
}
