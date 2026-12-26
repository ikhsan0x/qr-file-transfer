import { beforeAll, describe, expect, it } from 'vitest';
import { randomFrom } from '../../scripts/camera.ts';
import { loadCodec, loadPacker, testDocument, testFile, testText } from '../../scripts/film.ts';
import { Assembler } from '../../src/lib/assembler.ts';
import type { Codec, PacketSender } from '../../src/lib/codec/codec.ts';
import {
  MAX_FILE_SIZE,
  MAX_SENT_SIZE,
  packContainer,
  TooLarge,
  unpackContainer,
  type Container,
} from '../../src/lib/container.ts';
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
  const result = await unpackContainer(rebuilt, loadPacker);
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
    const file = testFile(MAX_SENT_SIZE, 5);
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
    const result = await unpackContainer(
      (await packContainer({ name, type: '', size: 0 }, testFile(10, 1))).bytes,
      loadPacker,
    );
    if (typeof result === 'string') throw new Error(result);
    expect(result.info.name).toMatch(/^laporan akhir.*\.pdf$/);
  });

  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\a\\b.txt', 'b.txt'],
    ['foto\u202egpj.exe', 'fotogpj.exe'],
    ['..', 'file'],
  ])('cleans the name %j', async (name, expected) => {
    const result = await unpackContainer(
      (await packContainer({ name, type: '', size: 0 }, testFile(10, 1))).bytes,
      loadPacker,
    );
    expect(typeof result === 'object' && result.info.name).toBe(expected);
  });

  it('notices a single wrong byte', async () => {
    const { bytes } = await packContainer({ name: 'a.bin', type: '', size: 0 }, testFile(5000, 1));
    bytes[bytes.length - 1] ^= 1;
    expect(await unpackContainer(bytes, loadPacker)).toBe('checksum');
  });

  it('stops unpacking data that is larger than announced', async () => {
    const { bytes } = await packContainer({ name: 'a.txt', type: '', size: 0 }, new Uint8Array(5_000_000));
    // Rewrites the announced size without changing the length of the header.
    const at = Buffer.from(bytes.buffer).indexOf('5000000');
    bytes.set(new TextEncoder().encode('     50'), at);
    expect(await unpackContainer(bytes, loadPacker)).toBe('checksum');
  });
});

describe('stronger compression', () => {
  const info = { name: 'a', type: '', size: 0 };
  const pack = (file: Uint8Array<ArrayBuffer>) => packContainer(info, file, loadPacker);

  /** What a receiver with the first version of this page could read. */
  const isOldFormat = ({ bytes }: Container) => bytes[0] === 1 && bytes[1] <= 1;

  it.each([
    ['text', testText(400_000, 1), 0.8],
    ['a compressed document', testDocument(1_500_000, 2), 0.85],
  ])('beats deflate for %s', async (_, file, share) => {
    const [packed, deflated] = await Promise.all([pack(file), packContainer(info, file)]);
    expect(packed.bytes.length).toBeLessThan(deflated.bytes.length * share);
    expect(packed.needsUpdate).toBe(true);
    await expectIntact(receive(packed, LEVELS[2], () => false), file);
  });

  it('is left out when it does not help, so older receivers still work', async () => {
    for (const file of [testFile(300_000, 3), testText(5_000, 4)]) {
      const container = await pack(file);
      expect(isOldFormat(container)).toBe(true);
      expect(container.needsUpdate).toBe(false);
      await expectIntact(container.bytes, file);
    }
  });

  it('gives way to deflate when it cannot run', async () => {
    const file = testText(400_000, 5);
    const broken = () => Promise.reject(new Error('no memory'));
    const container = await packContainer(info, file, broken);
    expect(container.compressed && isOldFormat(container)).toBe(true);
  });

  it('lets a file through that is larger than 10 MB but shrinks below', async () => {
    const file = testText(MAX_SENT_SIZE + 2_000_000, 6);
    const container = await pack(file);
    expect(container.bytes.length).toBeLessThan(MAX_SENT_SIZE / 2);
    expect(container.needsUpdate).toBe(true);
    await expectIntact(container.bytes, file);
  });

  it('refuses files that stay too large, and says how large', async () => {
    const file = testFile(MAX_SENT_SIZE + 1, 7);
    await expect(pack(file)).rejects.toMatchObject({ sent: file.length });
    await expect(pack(new Uint8Array(MAX_FILE_SIZE + 1))).rejects.toBeInstanceOf(TooLarge);
  });

  it('notices damage and a wrong size', async () => {
    const { bytes } = await pack(testDocument(500_000, 8));
    for (const at of [bytes.length - 1, bytes.length >> 1, 700]) {
      const damaged = bytes.slice();
      damaged[at] ^= 4;
      expect(await unpackContainer(damaged, loadPacker)).toBe('checksum');
    }
    const at = Buffer.from(bytes.buffer).indexOf('"s":') + 4;
    bytes[at] = '9'.charCodeAt(0);
    expect(await unpackContainer(bytes, loadPacker)).toBe('checksum');
  });

  it('recognises a sender that is newer than this page', async () => {
    const { bytes } = await packContainer(info, testFile(5_000, 9));
    bytes[0] = 3;
    const assembler = new Assembler(1, bytes.length);
    assembler.addOne(0, bytes.subarray(0, 568));
    expect(assembler).toMatchObject({ info: null, isTooNew: true });
    expect(await unpackContainer(bytes, loadPacker)).toBe('format');
  });
});
