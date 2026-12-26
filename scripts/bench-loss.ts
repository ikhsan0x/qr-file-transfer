/**
 * Recovery when codes go missing, without any pictures: packets are dropped at
 * random or in bursts, the rest goes through the same code as on the page.
 *
 *   npm run bench:loss
 */

import { Assembler } from '../src/lib/assembler.ts';
import { MAX_SENT_SIZE, packContainer, unpackContainer } from '../src/lib/container.ts';
import { LEVELS, Schedule } from '../src/lib/profiles.ts';
import { randomFrom } from './camera.ts';
import { loadCodec, loadPacker, testFile } from './film.ts';

const codec = await loadCodec();
const level = LEVELS[3];
const sizes: [string, number][] = [
  ['1 KB', 1024],
  ['100 KB', 100 * 1024],
  ['1 MB', 1024 * 1024],
  ['10 MB', MAX_SENT_SIZE],
];
const random = randomFrom(2026);

/** Loses `share` of all codes. Bursts drop half a second of codes at a time. */
function dropper(share: number, burst: boolean): () => boolean {
  if (!burst) return () => random() < share;
  const length = (level.cells * level.fps) / 2;
  let left = 0;
  let lost = false;
  return () => {
    if (left-- <= 0) {
      left = length;
      lost = random() < share;
    }
    return lost;
  };
}

console.log('size     lost        needed  extra  codes shown  rebuild   result');
for (const [name, bytes] of sizes) {
  const file = testFile(bytes, bytes);
  const container = await packContainer({ name: 'loss.bin', type: '', size: bytes }, file);
  const sender = codec.createSender(container.bytes, container.transferId);
  for (const [share, burst] of [[0, false], [0.1, false], [0.5, false], [0.9, false], [0.5, true]] as const) {
    const assembler = new Assembler(container.transferId, container.bytes.length);
    const schedule = new Schedule(container.bytes.length, random);
    const lost = dropper(share, burst);
    let shown = 0;
    let rebuilt: Uint8Array<ArrayBuffer> | null = null;
    let milliseconds = 0;
    while (!rebuilt) {
      const esi = schedule.next(level.perCode);
      shown++;
      if (lost()) continue;
      const packet = codec.openPacket(sender.packet(esi, level.perCode, { columns: 3, rows: 2, index: shown % 6 }))!;
      assembler.add(packet.esi, packet.symbols);
      if (!assembler.ready) continue;
      const start = performance.now();
      rebuilt = assembler.rebuild(codec);
      milliseconds = performance.now() - start;
    }
    const result = await unpackContainer(rebuilt, loadPacker);
    const intact = typeof result === 'object' && Buffer.compare(result.file, file) === 0;
    if (!intact) process.exitCode = 1;
    console.log(
      name.padEnd(8),
      `${share * 100}%${burst ? ' bursts' : ''}`.padEnd(11),
      String(assembler.needed).padStart(6),
      String(assembler.received - assembler.needed).padStart(6),
      String(shown).padStart(12),
      `${milliseconds.toFixed(0)} ms`.padStart(8),
      ` ${intact ? 'intact' : 'DAMAGED'}`,
    );
  }
  sender.free();
}
