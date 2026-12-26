/** Films a complete transfer with the pretend camera, on all processor cores. */

import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { Codec } from '../src/lib/codec/codec.ts';
import { packContainer } from '../src/lib/container.ts';
import { cellsFor, chooseLayout, LEVELS, Schedule } from '../src/lib/profiles.ts';
import { Camera, randomFrom, screenOf, type CameraSettings } from './camera.ts';

export interface Film {
  path: string;
  /** Size of the random test file. */
  bytes: number;
  name: string;
  seed: number;
  /** Index into LEVELS. */
  level: number;
  settings: CameraSettings;
  seconds: number;
}

export async function loadCodec(): Promise<Codec> {
  const file = new URL('../src/lib/codec/codec.wasm', import.meta.url);
  return Codec.load(await WebAssembly.compile(readFileSync(file)));
}

/** Random bytes do not compress, so sizes and speeds are not flattered. */
export function testFile(bytes: number, seed: number): Uint8Array<ArrayBuffer> {
  const random = randomFrom(seed);
  return Uint8Array.from({ length: bytes }, () => random() * 256);
}

export async function film(film: Film): Promise<void> {
  const { settings } = film;
  const header = Buffer.from(`YUV4MPEG2 W${settings.width} H${settings.height} F${settings.fps}:1 Ip A1:1 C420jpeg\n`);
  const file = openSync(film.path, 'w');
  writeSync(file, header, 0, header.length, 0);
  closeSync(file);
  const frames = Math.ceil(film.seconds * settings.fps);
  const workers = Math.min(availableParallelism(), frames);
  await Promise.all(
    Array.from({ length: workers }, (_, i) => {
      const from = Math.floor((frames * i) / workers);
      const to = Math.floor((frames * (i + 1)) / workers);
      return new Promise<void>((resolve, reject) => {
        const worker = new Worker(fileURLToPath(import.meta.url), {
          workerData: { film, from, to, offset: header.length },
        });
        worker.on('message', () => resolve());
        worker.on('error', reject);
      });
    }),
  );
}

async function filmPart(film: Film, from: number, to: number, offset: number): Promise<void> {
  const { settings, seed } = film;
  const level = LEVELS[film.level];
  const data = testFile(film.bytes, seed);
  const container = await packContainer({ name: film.name, type: '', size: data.length }, data);
  const layout = chooseLayout(level, cellsFor(level, container.bytes.length), settings.width / settings.height);
  const sender = (await loadCodec()).createSender(container.bytes, container.transferId);
  const camera = new Camera(settings, layout, seed + from + 1);
  const screen = screenOf(sender, new Schedule(container.bytes.length, randomFrom(seed + 99)), level, layout);

  const { width, height, fps } = settings;
  const marker = Buffer.from('FRAME\n');
  const picture = width * height;
  const frameBytes = marker.length + picture * 1.5;
  const chroma = Buffer.alloc(picture / 2, 128);
  const file = openSync(film.path, 'r+');
  for (let i = from; i < to; i++) {
    // Real cameras and screens drift against each other a little.
    const luma = camera.shoot((i * 1000.7) / fps, 1000 / level.fps, screen);
    let at = offset + i * frameBytes;
    at += writeSync(file, marker, 0, marker.length, at);
    at += writeSync(file, luma, 0, picture, at);
    writeSync(file, chroma, 0, chroma.length, at);
  }
  closeSync(file);
}

if (!isMainThread && workerData?.film) {
  const { film, from, to, offset } = workerData;
  await filmPart(film, from, to, offset);
  parentPort!.postMessage('done');
}
