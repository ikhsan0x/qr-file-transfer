import { beforeAll, describe, expect, it } from 'vitest';
import { loadCodec, testFile } from '../../scripts/film.ts';
import { HEADER_SIZE, SYMBOL_SIZE, type Codec } from '../../src/lib/codec/codec.ts';
import { GAP, gridLayout, LEVELS } from '../../src/lib/profiles.ts';
import type { Scanner } from '../../src/lib/scanner.ts';
import { loadScanner, toPicture } from './helpers.ts';

let codec: Codec;
let scanner: Scanner;

beforeAll(async () => {
  [codec, scanner] = await Promise.all([loadCodec(), loadScanner()]);
});

describe('codes on screen', () => {
  it('fit their payload at every level', () => {
    for (const { version, perCode } of LEVELS) {
      expect(codec.capacity(version)).toBeGreaterThanOrEqual(HEADER_SIZE + perCode * SYMBOL_SIZE);
    }
  });

  it.each(LEVELS.map((level, i) => [i + 1, level] as const))('are read back at level %i', (_, level) => {
    const sender = codec.createSender(testFile(100_000, 3), 0xfedc_ba98);
    const layout = gridLayout(level.version, 2, 1);
    sender.beginFrame(layout.width, layout.height);
    for (const index of [0, 1]) {
      const left = GAP + index * (layout.side + GAP);
      const grid = { columns: 2, rows: 1, index };
      sender.paint(level.version, 5000 + index * 100, level.perCode, grid, layout.width, left, GAP);
    }
    const pixels = new Uint8ClampedArray(layout.width * layout.height * 4);
    sender.endFrame(pixels);

    const picture = toPicture(pixels, layout.width, layout.height, 3);
    const codes = scanner.scan(picture, layout.width * 3, layout.height * 3);
    const packets = codes.map(({ bytes }) => codec.openPacket(bytes)!).sort((a, b) => a.esi - b.esi);
    expect(packets.map(({ esi, transferId, length, grid }) => ({ esi, transferId, length, grid }))).toEqual(
      [0, 1].map((index) => ({
        esi: 5000 + index * 100,
        transferId: 0xfedc_ba98,
        length: 100_000,
        grid: { columns: 2, rows: 1, index },
      })),
    );
    expect(packets[0].symbols).toHaveLength(level.perCode * SYMBOL_SIZE);
  });
});

describe('packets', () => {
  it('are refused when damaged, cut short or foreign', () => {
    const sender = codec.createSender(testFile(5000, 1), 1);
    const packet = sender.packet(20, 2, { columns: 1, rows: 1, index: 0 });
    expect(codec.openPacket(packet)?.esi).toBe(20);
    const damaged = packet.slice();
    damaged[700] ^= 1;
    expect(codec.openPacket(damaged)).toBeNull();
    expect(codec.openPacket(packet.subarray(0, HEADER_SIZE + SYMBOL_SIZE))).toBeNull();
    expect(codec.openPacket(new TextEncoder().encode('https://example.com'))).toBeNull();
  });
});
