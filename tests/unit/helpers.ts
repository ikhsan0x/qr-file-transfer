import { readFileSync } from 'node:fs';
import { Scanner } from '../../src/lib/scanner.ts';

export async function loadScanner(): Promise<Scanner> {
  const file = new URL('../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm', import.meta.url);
  return Scanner.load(await WebAssembly.compile(readFileSync(file)));
}

/** Enlarges a module canvas to a grayscale picture. */
export function toPicture(pixels: Uint8ClampedArray, width: number, height: number, scale: number): Uint8Array {
  const picture = new Uint8Array(width * height * scale * scale);
  for (let y = 0; y < height * scale; y++) {
    for (let x = 0; x < width * scale; x++) {
      picture[y * width * scale + x] = pixels[(Math.floor(y / scale) * width + Math.floor(x / scale)) * 4];
    }
  }
  return picture;
}
