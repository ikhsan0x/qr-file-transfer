# Compression

Every byte that does not have to be shown saves about 8 microseconds at the default speed. The first version of this page used the browser's own deflate. That helps with plain text, but most files people send are compressed already: photos, office documents, PDF, PNG. This page explains what replaced it, and why.

Measured on December 26, 2026 on a cloud machine (Xeon, 2.3 GHz), in Node 22 or Chromium 158. **No phone has been measured yet.** `npm run bench:pack -- <files>` prints the deflate and packer columns for your own files.

## What was compared

Sizes in percent of the original file. LZMA, Brotli and Zstandard ran at their strong settings (9, 11, 19). A bold value is what is sent, "skipped" means that packing would not save time.

| File | Size | Deflate, as before | Zstandard | Brotli | LZMA | Packer |
| --- | --- | --- | --- | --- | --- | --- |
| JPG, camera photo | 5.4 MB | 100 | 100 | 100 | 100 | **75** |
| JPG, another camera | 4.0 MB | 100 | 100 | 100 | 100 | **79** |
| PNG, screenshot | 6.1 MB | 97 | 96 | 96 | 97 | **46** |
| PNG, diagram | 5.6 MB | 99 | 100 | 99 | 100 | **68** |
| PNG, photo | 6.4 MB | **100** | 100 | | | 79, skipped |
| PDF, book | 4.9 MB | 87 | 81 | 80 | 80 | **20** |
| PDF, report with pictures | 1.3 MB | 98 | 97 | 97 | 98 | **82** |
| PDF, scanned pages | 6.4 MB | **96** | 95 | 95 | 97 | 97, skipped |
| DOCX | 0.6 MB | 100 | 100 | 100 | 100 | **56** |
| XLSX | 5.5 MB | 99 | 97 | | | **65** |
| PPTX | 3.2 MB | 99 | 98 | 99 | 99 | **44** |
| EPUB with pictures | 2.2 MB | 100 | 99 | 99 | 100 | **80** |
| APK | 4.2 MB | **46** | 40 | 39 | 37 | 40, skipped |
| Text, Indonesian | 5.2 MB | 21 | 8 | 8 | 8 | **5** |
| Log | 0.7 MB | 25 | 20 | 19 | 19 | **18** |
| JSON | 2.1 MB | 8 | 5 | 4 | 5 | **3** |
| Source code in a TAR | 7.4 MB | 17 | 11 | 11 | 11 | **10** |
| MP4 | 9.3 MB | **100** | 99 | 99 | 100 | 100, skipped |
| GIF | 9.4 MB | **74** | 60 | 59 | 59 | 78, skipped |

A stronger general method alone does little for photos and documents. What helps is to open them first.

## How the packer works

`packer/` is a Rust crate, compiled to a WebAssembly file of 850 KB (about 190 KB to download).

1. **Open.** Office documents, PDF, PNG, ZIP, EPUB and APK files hold deflate streams. [Preflate](https://github.com/microsoft/preflate-rs) unpacks them and notes how the original program compressed them, so that the receiver can repeat it bit by bit. [Lepton](https://github.com/microsoft/lepton_jpeg_rust) replaces the last step of JPEG compression with a better one, also without changing a bit. Both also work on pictures inside documents.
2. **Cut.** Passages of 400 bytes or more that appeared before are replaced by a reference.
3. **Predict.** [PPMd](https://github.com/hasenbanck/ppmd-rust) packs the rest, with separate statistics for text, pixels and other data. It is stronger than LZMA on text and needs a fraction of the time to pack.

The receiver does the same backwards by itself, and compares the SHA-256 of the result with the original.

## Whole transfers

The real receive page in Chromium, a pretend 1080p camera at 30 fps, level 3. From the first code to the unpacked and checked file:

| File | Before | Now |
| --- | --- | --- |
| PDF, book, 4.9 MB | 32.5 s | 8.2 s |
| PNG, screenshot, 6.1 MB | 44.4 s | 24.3 s |
| JPG, camera photo, 5.4 MB | 40.5 s | 31.3 s |
| DOCX, 0.6 MB | 4.7 s | 3.2 s |

Before the first code appears, the sender packs the file, unpacks it again and compares. In the browser that took 2 seconds for the photo and the DOCX, 3 for the PDF, 11 for the screenshot and 13 for a 10 MB PPTX.

## When packing is skipped

For every byte that PPMd produces, the two devices need about 2.5 microseconds together. When that is longer than the saved bytes would take on the screen at the default speed, the file goes out with deflate or as it is. This is why video, scans, photos stored as PNG and APK files are left alone. A file that only fits below 10 MB when packed is always packed.

## Limits

- **10 MB after compression.** That is what goes over the screen.
- **50 MB before.** Both devices hold the original in memory several times. With a 50 MB log file the sending page peaked at 626 MB and the receiving page at 547 MB, an empty page takes about 110. With 100 MB the sender reached 886 MB, which may be too much for older phones. The bound also limits how much a hostile sender can make a receiver unpack.
- **64 MB of opened contents**, on top of the file. Streams that do not fit stay closed. The WebAssembly memory ends at 1 GB, after that the sender falls back to deflate.

## Safeguards

- The sender unpacks every packed file and compares it before the first code is shown. The receiver runs the same WebAssembly file, so what works on one works on the other.
- If packing fails for any reason, the file is sent with deflate as before.
- The versions of Preflate, Lepton and PPMd are fixed in `packer/Cargo.toml`. A new version may read old files differently. Changing one needs a new number for `FORMAT` in `packer/src/lib.rs` and for the container version in `src/lib/container.ts`.

## Older receivers

A phone can still have the first version of this page stored for offline use. It understands files that are stored or use deflate, up to 10 MB, and the sender still uses that format whenever packing does not help. It cannot read packed files: it never shows a file name and rejects the file at the end. The sending page therefore says what to do when no name appears.

From this version on, a receiver that meets an unknown format says so right away. The page itself is also loaded from the network first and from storage only without a connection, so new formats reach both devices sooner.

## License note

Preflate depends on a crate named `cabac`, which is under the LGPL. `packer/cabac/` replaces it with a small coder written for this project, so every part of the packer has a permissive license. They are listed in `public/licenses.txt`.
