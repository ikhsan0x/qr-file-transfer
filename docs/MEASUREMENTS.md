# Measurements

Taken on December 26, 2026 on a cloud machine with 4 virtual cores (Xeon, 2.1 GHz), Chromium 158 without a GPU. All test files are random bytes, which do not compress. [COMPRESSION.md](COMPRESSION.md) has the numbers for real files.

**Everything here is simulated.** `scripts/camera.ts` films the sender's frames with a pretend phone camera, and the browser plays that film as its webcam. The receive page is the real one. The simulation covers perspective, defocus, noise, hand movement, exposure time, the rolling shutter and a slow screen. It does not cover autofocus, moiré, reflections, automatic exposure or a phone that gets hot and slows down.

## Speed in the browser

`npm run bench:camera`, 12 seconds per level. "Shown" is what the sender puts on the screen, so it is the most that can arrive.

| Level | Shown | 1080p, 30 fps | 1080p, 60 fps | Dim and shaky, 30 fps | 4K, 30 fps |
| --- | --- | --- | --- | --- | --- |
| 1 | 22 KB/s | 22 KB/s | | 22 KB/s | |
| 2 | 65 KB/s | 64 KB/s | | 66 KB/s | |
| 3 | 130 KB/s | 131 KB/s | | 131 KB/s | |
| 4 | 195 KB/s | 195 KB/s | 196 KB/s | 118 KB/s | |
| 5 | 292 KB/s | 190 KB/s | 289 KB/s | | |
| 6 | 324 KB/s | | | | 316 KB/s |

Values can end up slightly above "shown" because a sample starts and ends in the middle of a frame.

Complete 10 MB transfers, from the first code to the checked file:

| Level | Camera | Time | Speed | Symbols received, at least 18,461 needed |
| --- | --- | --- | --- | --- |
| 4 | 1080p, 30 fps | 52.8 s | 194 KB/s | 18,465 |
| 5 | 1080p, 60 fps | 35.5 s | 288 KB/s | 18,465 |

Reading one 1080p frame with six codes took 21 to 46 ms, spread over up to three workers.

## Recovery

`npm run bench:loss` drops codes before they reach the receiver. Every file came out intact.

| File | Lost codes | Symbols needed | Extra symbols | Codes shown | Rebuild |
| --- | --- | --- | --- | --- | --- |
| 100 KB | 50% | 181 | 2 | 119 | 1 ms |
| 1 MB | 50% | 1,847 | 1 | 1,254 | 16 ms |
| 10 MB | none | 18,461 | 4 | 6,312 | 310 ms |
| 10 MB | 10% | 18,461 | 4 | 7,056 | 261 ms |
| 10 MB | 50% | 18,461 | 4 | 12,676 | 251 ms |
| 10 MB | 50%, half a second at a time | 18,461 | 4 | 13,142 | 320 ms |
| 10 MB | 90% | 18,461 | 4 | 63,870 | 301 ms |

The extra symbols come mostly from a code holding three at once, not from the recovery itself.

## Why these choices

**Frame rate.** A camera collects light row by row while the screen redraws row by row. When the picture changes too often, most shots contain parts of two frames and cannot be read. A 30 fps camera reads about 20 different frames per second at best. At level 5 it reads 190 KB/s where level 4 gives 195, so more than 20 frames per second only pays off with a 60 fps camera.

**Sharpening.** The QR reader looks at single pixels. In dim, shaky pictures it read 1.1 of 6 codes per frame at level 3, and none at level 4. A small filter that smooths noise and pushes every pixel away from its surroundings three pixels further out raised that to 3.8 and 3.5, for 1.4 ms per frame. In the browser, level 3 went from 6 to 131 KB/s in dim light. Distances from two to five pixels work equally well at levels 1, 2 and 3, but level 4 needs two or three.

**One RaptorQ block.** The whole file is a single block. With several blocks the receiver would have to wait for the slowest one. Preparing or rebuilding 10 MB takes about 0.3 seconds, so there is no reason to split.

**Fixed QR mask.** Normal encoders try eight masks per code and keep the best. The payload is already mixed with a pseudo-random pattern, so one mask is as good as another, and drawing six codes takes about a millisecond.
