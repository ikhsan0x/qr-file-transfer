/**
 * Compares the packer with the browser's own compression for real files.
 *
 *   npm run bench:pack -- photo.jpg report.docx ...
 *
 * "saved" is the time that the smaller file saves on the screen at the default
 * speed. Packing and unpacking happen before and after the transfer.
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { performance } from 'node:perf_hooks';
import { MAX_SENT_SIZE, packContainer } from '../src/lib/container.ts';
import { pack, unpack } from '../src/lib/packer/packer.ts';
import { DEFAULT_LEVEL, LEVELS, levelRate } from '../src/lib/profiles.ts';
import { loadPacker } from './film.ts';

/** The page does the same with gains below one percent. */
const TINY_GAIN = 0.99;

const packer = await loadPacker();
const rate = levelRate(LEVELS[DEFAULT_LEVEL]);

async function timed<T>(work: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  return [await work(), (performance.now() - start) / 1000];
}

console.log('file                             size    deflate     packed    pack  unpack   saved');
for (const path of process.argv.slice(2)) {
  const file = new Uint8Array(readFileSync(path));
  const info = { name: '', type: '', size: file.length };
  const before = await packContainer(info, file).then(
    ({ bytes }) => bytes.length,
    (error) => error.sent as number,
  );
  const [packed, packing] = await timed(() => pack(packer, file, before, MAX_SENT_SIZE));
  const share = (bytes: number) => `${((bytes / file.length) * 100).toFixed(1)}%`.padStart(10);
  const start = `${basename(path).slice(0, 26).padEnd(26)} ${(file.length / 1e6).toFixed(2).padStart(7)} MB ${share(before)}`;
  if (!packed || packed.length > before * TINY_GAIN) {
    console.log(`${start}   not worth it, found out in ${packing.toFixed(1)} s`);
    continue;
  }
  const [restored, unpacking] = await timed(() => unpack(packer, packed, file.length));
  if (!restored || Buffer.compare(restored, file) !== 0) throw new Error(`${path} did not survive`);
  const seconds = [packing, unpacking, (before - packed.length) / rate].map((s) => `${s.toFixed(1)} s`.padStart(7));
  console.log(`${start} ${share(packed.length)} ${seconds.join(' ')}`);
}
