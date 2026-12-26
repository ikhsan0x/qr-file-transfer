/**
 * Measures the real page in a real Chromium that watches a filmed transfer.
 *
 *   npm run build && npm run preview -- --port 4173 &
 *   npm run bench:camera                   every level, 12 seconds each
 *   npm run bench:camera -- --full 3       one complete 10 MB transfer at level 3
 *   npm run bench:camera -- --camera 60    1080p at 60 fps, also: 30, 4k, dim
 *   npm run bench:camera -- --full 3 --file photo.jpg [--deflate]
 *                                          a file of yours, packed or as before
 *
 * The browser decodes the film on the same processor that runs the page, so a
 * phone has less to do here than this machine has.
 */

import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { SYMBOL_SIZE, symbolCount } from '../src/lib/codec/codec.ts';
import { MAX_SENT_SIZE } from '../src/lib/container.ts';
import { LEVELS, levelRate } from '../src/lib/profiles.ts';
import { launch, SITE } from '../tests/e2e/browser.ts';
import { PHONE_30, PHONE_4K, PHONE_60, PHONE_DIM } from './camera.ts';
import { film, filmContainer } from './film.ts';

const { values } = parseArgs({
  options: {
    full: { type: 'string' },
    camera: { type: 'string', default: '30' },
    levels: { type: 'string' },
    file: { type: 'string' },
    deflate: { type: 'boolean' },
  },
});
const cameras = { '30': PHONE_30, '60': PHONE_60, '4k': PHONE_4K, dim: PHONE_DIM };
const camera = cameras[values.camera as keyof typeof cameras];
if (!camera) throw new Error(`Unknown camera "${values.camera}"`);

interface Result {
  received: number;
  seconds: number;
  frames: number;
  codes: number;
  scanMs: number;
  finishedAfter?: number;
}

/** Watches the messages between the page and its workers, the page is unchanged. */
function watchWorkers(): void {
  const seen = { first: 0, last: 0, received: 0, start: 0, frames: 0, codes: 0, scanMs: 0, finished: 0 };
  (window as unknown as { seen: typeof seen }).seen = seen;
  window.Worker = class extends Worker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener('message', ({ data }) => {
        const now = performance.now();
        if (data.type === 'progress') {
          if (!seen.first) {
            seen.first = now;
            seen.start = data.received;
          }
          seen.last = now;
          seen.received = data.received;
        } else if (data.type === 'scanned') {
          seen.frames++;
          seen.codes += data.codes.length;
          seen.scanMs += data.milliseconds;
        } else if (data.type === 'done') {
          seen.finished = now;
        }
      });
    }
  };
}

function source(bytes: number) {
  return { bytes, name: 'bench.bin', seed: 11, file: values.file, deflateOnly: values.deflate };
}

async function measure(level: number, bytes: number, seconds: number, full: boolean): Promise<Result> {
  const path = join(tmpdir(), `bench-${process.pid}-${level}.y4m`);
  await film({ ...source(bytes), path, level, settings: camera, seconds });
  const browser = await launch(path);
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    await page.addInitScript(watchWorkers);
    await page.goto(`${SITE}#receive`);
    if (camera === PHONE_4K) await page.getByLabel('Camera').selectOption('detail');
    await page.getByRole('button', { name: 'Open camera' }).click();
    if (full) await page.getByRole('heading', { name: 'File received intact' }).waitFor({ timeout: seconds * 2000 });
    else await page.waitForTimeout(seconds * 1000);
    return await page.evaluate(() => {
      const { seen } = window as unknown as { seen: Record<string, number> };
      return {
        received: seen.received - seen.start,
        seconds: (seen.last - seen.first) / 1000,
        frames: seen.frames,
        codes: seen.codes,
        scanMs: seen.scanMs / seen.frames,
        finishedAfter: seen.finished ? (seen.finished - seen.first) / 1000 : undefined,
      };
    });
  } finally {
    await browser.close();
    rmSync(path);
  }
}

console.log(`Camera ${values.camera}: ${camera.width}x${camera.height} at ${camera.fps} fps`);
if (values.full !== undefined) {
  const level = Number(values.full) - 1;
  const film = { ...source(MAX_SENT_SIZE), path: '', level, settings: camera, seconds: 0 };
  const { length } = (await filmContainer(film)).bytes;
  const result = await measure(level, MAX_SENT_SIZE, (length / levelRate(LEVELS[level])) * 1.6 + 2, true);
  const rate = length / 1024 / result.finishedAfter!;
  console.log(
    `level ${level + 1}: ${(length / 1024 / 1024).toFixed(2)} MB on screen in ${result.finishedAfter!.toFixed(1)} s, ${rate.toFixed(0)} KB/s,`,
    `${result.received} of at least ${symbolCount(length)} symbols, ${result.scanMs.toFixed(0)} ms per frame`,
  );
} else {
  const chosen = values.levels?.split(',').map((level) => Number(level) - 1) ?? LEVELS.map((_, i) => i);
  for (const index of chosen) {
    const level = LEVELS[index];
    // Large enough that no level can finish early.
    const { received, seconds, frames, codes, scanMs } = await measure(index, 8_000_000, 12, false);
    const rate = (received * SYMBOL_SIZE) / 1024 / seconds;
    const best = levelRate(level) / 1024;
    console.log(
      `level ${index + 1}: ${rate.toFixed(0)} KB/s of ${best.toFixed(0)} shown (${((rate / best) * 100).toFixed(0)}%),`,
      `10 MB in about ${(MAX_SENT_SIZE / 1024 / rate).toFixed(0)} s,`,
      `${(frames / seconds).toFixed(0)} frames/s, ${(codes / frames).toFixed(1)} codes each, ${scanMs.toFixed(0)} ms per frame`,
    );
  }
}
