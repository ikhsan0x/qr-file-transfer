# QR file transfer

Sends a file from one screen to another device's camera through a stream of changing QR codes. The file is compressed first and may be up to 10 MB after that. The bytes are inside the codes: there is no server, no pairing and no network connection between the devices, and after the first visit the page also works offline.

## Use it

1. Open the site on both devices. The send page shows a normal QR code that opens the receive page.
2. **Send** on the first device: pick a file. The screen starts to show codes.
3. **Receive** on the second device: open the camera and point it at the screen until it says that the file arrived.

Turn the sending screen's brightness up. If the receiver struggles, lower the speed on the sending screen. The receiver keeps what it already has.

## Speed

Measured with the real page in Chromium, which watched a simulated phone camera. **No physical phone has been measured yet**, so expect less in practice.

| Level | On screen | Made for | 10 MB, simulated |
| --- | --- | --- | --- |
| 1 Safest | 2 codes, 10 per second | bad light, old phones | 7 min 46 s |
| 2 Safe | 2 larger codes, 15 per second | shaky hands | 2 min 40 s |
| 3 Normal (default) | 6 codes, 20 per second | any 1080p camera | 1 min 18 s |
| 4 Fast | 6 denser codes, 20 per second | a steady 1080p camera | 53 s |
| 5 Turbo | same codes, 30 per second | 1080p at 60 fps | 36 s |
| 6 Maximum | 6 largest codes, 20 per second | 4K | about 32 s |

These times are for 10 MB on the screen. Most files need less, because the page opens and repacks them first, without losing a bit:

| File | On screen |
| --- | --- |
| Photo (JPG) | about 25% less |
| Word, Excel or PowerPoint file | about 25 to 55% less |
| PDF | about 20 to 80% less, scanned pages almost nothing |
| Screenshot or diagram (PNG) | about 30 to 55% less |
| Text, JSON, logs, source code | about 75 to 97% less |
| Video, GIF, APK, photo stored as PNG | nothing beyond ordinary compression |

[docs/MEASUREMENTS.md](docs/MEASUREMENTS.md) has all speeds, the conditions and the commands to repeat them, [docs/COMPRESSION.md](docs/COMPRESSION.md) the compression.

## What happens to skipped codes

Nothing needs to be repeated. The file is turned into a practically endless supply of [RaptorQ](https://www.rfc-editor.org/rfc/rfc6330) symbols, and any set of symbols that is about as large as the file rebuilds it. A missed code is replaced by whichever code is read next. In the tests a 10 MB file arrives intact with 90% of all codes lost, it only takes ten times as long.

Further safeguards:

- **Per code:** a CRC-32 on top of the QR code's own error correction.
- **Per file:** a SHA-256 check before the file is offered for saving. A packed file is also unpacked and compared on the sending side before the first code appears.
- **Two files in view:** every code carries a transfer id, so files never mix.
- **Closed tab or locked phone:** progress is stored on the receiving device for 7 days. Point the camera at the same file again and it continues.
- **Speed changed or sender restarted:** symbols have the same size at every level, and a restarted sender continues at a random place, so nothing is lost or repeated.
- **Trouble:** the receive page says whether to aim better, step back, slow down or speed up.

## How it works

```text
file > pack   > RaptorQ symbols > packets > QR codes > screen
                                                          |
file < unpack < RaptorQ rebuild < packets < QR reader < camera
```

- `codec/`: Rust crate compiled to WebAssembly. RaptorQ (from the [raptorq](https://github.com/cberner/raptorq) crate), the packet format, a QR encoder that draws six codes in about a millisecond, and a sharpening filter for camera pictures.
- `packer/`: second Rust crate, the compression. It opens documents, PDF, PNG and JPG files and packs their contents. When that is not worth the time, the browser's own deflate is used.
- `src/workers/`: one worker draws frames, up to four read camera frames with [zxing-wasm](https://github.com/Sec-ant/zxing-wasm), one collects symbols, rebuilds the file and unpacks it.
- `src/components/`: the pages, in Svelte 5, Indonesian and English.

The page's content security policy only allows connections to its own address, so it cannot send a file anywhere.

## Develop

Needs Node 22.18 or newer. Rust is only needed to change `codec/` or `packer/`.

```sh
npm ci
npm run dev          # http://localhost:5173
npm run check        # types
npm test             # unit tests, including 10 MB with lost codes
npx playwright install chromium
npm run test:e2e     # a filmed transfer in a real browser
npm run build:wasm   # after changes in codec/ or packer/
npm run bench:pack -- photo.jpg report.pdf   # sizes and times for your own files
```

A phone only opens its camera on HTTPS, so testing on a phone needs a deployed copy or a tunnel.

## Deploy

`npm run build` writes plain static files to `dist/`. All addresses are relative, so they work at the root of a domain and under a path.

- **Cloudflare Workers:** `npm run deploy`. The configuration is in `wrangler.jsonc`, the response headers in `public/_headers`.
- **GitHub Pages or Vercel:** publish `dist/` as it is, with `npm run build` as the build command. Only the extra response headers are missing there.

## Limits

- One file at a time, up to 10 MB after compression and 50 MB before.
- A receiver that still has the first version of this page stored cannot read packed files. Closing the page and opening it again with a connection updates it.
- Needs Safari 16.4 or newer, or a current Chrome, Edge or Firefox.
- The screen flickers quickly, which can be a problem for people with photosensitive epilepsy.

## Licenses

No license has been chosen for this code yet. The parts it builds on keep their own, listed in [public/licenses.txt](public/licenses.txt). Qualcomm has declared patents on RaptorQ to the IETF ([disclosure 2554](https://datatracker.ietf.org/ipr/2554/)): it promises not to assert them against devices without a mobile network standard and points makers of other devices to its usual device licenses.
