import { beforeAll, describe, expect, it } from 'vitest';
import { randomFrom } from '../../scripts/camera.ts';
import { loadCodec, testFile } from '../../scripts/film.ts';
import { Assembler } from '../../src/lib/assembler.ts';
import type { Codec, PacketSender } from '../../src/lib/codec/codec.ts';
import { MAX_FILE_SIZE, packContainer, unpackContainer, type Container } from '../../src/lib/container.ts';
import { LEVELS, Schedule, type Level } from '../../src/lib/profiles.ts';

let codec: Codec;

beforeAll(async () => {
  codec = await loadCodec();
});

const grid = { columns: 1, rows: 1, index: 0 };

function show(sender: PacketSender, schedule: Schedule, level: Level) {
  return codec.openPacket(sender.packet(schedule.next(level.perCode), level.perCode, grid))!;
}

/** Runs a transfer in which `lost` decides about every single code. */
function receive(container: Container, level: Level, lost: () => boolean, into?: Assembler): Uint8Array<ArrayBuffer> {
  const sender = codec.createSender(container.bytes, container.transferId);
  const schedule = new Schedule(container.bytes.length, randomFrom(8));
  const assembler = into ?? new Assembler(container.transferId, container.bytes.length);
  for (;;) {
    const packet = show(sender, schedule, level);
    if (lost()) continue;
    assembler.add(packet.esi, packet.symbols);
    const rebuilt = assembler.ready ? assembler.rebuild(codec) : null;
    if (rebuilt) {
      sender.free();
      return rebuilt;
    }
  }
}

async function expectIntact(rebuilt: Uint8Array<ArrayBuffer>, file: Uint8Array): Promise<void> {
  const result = await unpackContainer(rebuilt);
  if (typeof result === 'string') throw new Error(result);
  // Comparing megabytes with toEqual takes far too long.
  expect(Buffer.compare(result.file, file)).toBe(0);
}

describe('skipped codes', () => {
  it.each([0, 1, 567, 568, 40_000])('a file of %i bytes arrives', async (size) => {
    const file = testFile(size, 4);
    const container = await packContainer({ name: 'a.txt', type: 'text/plain', size }, file);
    await expectIntact(receive(container, LEVELS[2], () => false), file);
  });

  it.each([0.1, 0.5, 0.9])('10 MB arrives when %f of all codes are lost', async (share) => {
    const file = testFile(MAX_FILE_SIZE, 5);
    const container = await packContainer({ name: 'big.bin', type: '', size: file.length }, file);
    const random = randomFrom(6);
    await expectIntact(receive(container, LEVELS[3], () => random() < share), file);
  });

  it('changing the speed or restarting the sender keeps all progress', async () => {
    const file = testFile(300_000, 7);
    const container = await packContainer({ name: 'a.bin', type: '', size: file.length }, file);
    const sender = codec.createSender(container.bytes, container.transferId);
    const assembler = new Assembler(container.transferId, container.bytes.length);
    const half = assembler.needed / 2;
    const schedule = new Schedule(container.bytes.length, randomFrom(9));
    while (assembler.received < half) {
      const packet = show(sender, schedule, LEVELS[5]);
      assembler.add(packet.esi, packet.symbols);
    }
    // A new sender starts somewhere else and uses the smallest codes.
    await expectIntact(receive(container, LEVELS[0], () => false, assembler), file);
    expect(assembler.received).toBeLessThan(assembler.needed + 10);
    expect(assembler.duplicates).toBeLessThan(40);
  });

  it('repeated codes count only once', async () => {
    const container = await packContainer({ name: 'a.bin', type: '', size: 0 }, testFile(20_000, 1));
    const sender = codec.createSender(container.bytes, container.transferId);
    const assembler = new Assembler(container.transferId, container.bytes.length);
    const packet = codec.openPacket(sender.packet(900, 3, grid))!;
    expect(assembler.add(packet.esi, packet.symbols)).toBe(3);
    expect(assembler.add(packet.esi, packet.symbols)).toBe(0);
    expect(assembler).toMatchObject({ received: 3, duplicates: 3 });
  });

  it('two files never mix', async () => {
    const [a, b] = await Promise.all(
      [1, 2].map((seed) => packContainer({ name: 'same.bin', type: '', size: 0 }, testFile(5000, seed))),
    );
    expect(a.transferId).not.toBe(b.transferId);
    const packet = codec.openPacket(codec.createSender(b.bytes, b.transferId).packet(50, 2, grid))!;
    expect(new Assembler(a.transferId, a.bytes.length).matches(packet)).toBe(false);
  });
});

describe('the container', () => {
  it('compresses text and announces the file in the first symbol', async () => {
    const text = new TextEncoder().encode('baris yang sama berulang kali\n'.repeat(20_000));
    const container = await packContainer({ name: 'catatan.txt', type: 'text/plain', size: 0 }, text);
    expect(container.compressed).toBe(true);
    expect(container.bytes.length).toBeLessThan(text.length / 50);
    const assembler = new Assembler(container.transferId, container.bytes.length);
    const first = codec.openPacket(codec.createSender(container.bytes, container.transferId).packet(0, 2, grid))!;
    assembler.add(first.esi, first.symbols);
    expect(assembler.info).toEqual({ name: 'catatan.txt', type: 'text/plain', size: text.length });
    await expectIntact(receive(container, LEVELS[2], () => false), text);
  });

  it('gives the same file the same id, so a transfer can continue later', async () => {
    const pack = () => packContainer({ name: 'a.bin', type: '', size: 0 }, testFile(5000, 1));
    expect((await pack()).transferId).toBe((await pack()).transferId);
  });

  it('shortens long names but keeps the extension', async () => {
    const name = `${'laporan "akhir" 📄'.repeat(60)}.pdf`;
    const result = await unpackContainer((await packContainer({ name, type: '', size: 0 }, testFile(10, 1))).bytes);
    if (typeof result === 'string') throw new Error(result);
    expect(result.info.name).toMatch(/^laporan akhir.*\.pdf$/);
  });

  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\a\\b.txt', 'b.txt'],
    ['foto\u202egpj.exe', 'fotogpj.exe'],
    ['..', 'file'],
  ])('cleans the name %j', async (name, expected) => {
    const result = await unpackContainer((await packContainer({ name, type: '', size: 0 }, testFile(10, 1))).bytes);
    expect(typeof result === 'object' && result.info.name).toBe(expected);
  });

  it('notices a single wrong byte', async () => {
    const { bytes } = await packContainer({ name: 'a.bin', type: '', size: 0 }, testFile(5000, 1));
    bytes[bytes.length - 1] ^= 1;
    expect(await unpackContainer(bytes)).toBe('checksum');
  });

  it('stops unpacking data that is larger than announced', async () => {
    const { bytes } = await packContainer({ name: 'a.txt', type: '', size: 0 }, new Uint8Array(5_000_000));
    // Rewrites the announced size without changing the length of the header.
    const at = Buffer.from(bytes.buffer).indexOf('5000000');
    bytes.set(new TextEncoder().encode('     50'), at);
    expect(await unpackContainer(bytes)).toBe('checksum');
  });
});
