/** Owns the received symbols: progress, saving, rebuilding and the final check. */

import { Assembler } from '../lib/assembler.ts';
import { Codec, SYMBOL_SIZE, type Packet } from '../lib/codec/codec.ts';
import { unpackContainer, type FileInfo } from '../lib/container.ts';
import { packerModule } from '../lib/modules.ts';
import { deleteTransfer, loadChunks, saveProgress, transferKey } from '../lib/storage.ts';
import type { WorkerScope } from '../lib/worker-scope.ts';

export type AssembleRequest = { type: 'open'; module: WebAssembly.Module; ports: MessagePort[] } | { type: 'save' };

export type AssembleReply =
  | {
      type: 'progress';
      info: FileInfo | null;
      received: number;
      needed: number;
      /** Symbols that were already there from an earlier visit. */
      restored: number;
      containerLength: number;
    }
  | { type: 'other-transfer' }
  | { type: 'too-new' }
  | { type: 'rebuilding' }
  | { type: 'done'; info: FileInfo; file: ArrayBuffer }
  | { type: 'damaged' };

/** A different transfer takes over once the current one has been silent this long. */
const SWITCH_AFTER_MS = 1500;
const SAVE_EVERY_MS = 2000;

const scope = self as unknown as WorkerScope<AssembleRequest, AssembleReply>;
const reply = (message: AssembleReply, transfer: Transferable[] = []) => scope.postMessage(message, transfer);

let module: WebAssembly.Module;
let codec: Codec;
let current: Assembler | undefined;
let restored = 0;
let saved = 0;
let saving = Promise.resolve();
let lastPacketAt = 0;
let lastReportAt = 0;
let finished = false;
/** Packets are handled strictly one batch after the other. */
let queue: Promise<void> = Promise.resolve();

function report(force = false): void {
  const now = performance.now();
  if (!current || (!force && now - lastReportAt < 100)) return;
  lastReportAt = now;
  const { info, received, needed, length } = current;
  reply({ type: 'progress', info, received, needed, restored, containerLength: length });
}

/** Writes new symbols to disk. Failing is fine, the transfer goes on in memory. */
function save(): void {
  const transfer = current;
  if (!transfer || transfer.received === saved || finished) return;
  const chunk = transfer.since(saved);
  saved = transfer.received;
  const { transferId, length, info, received } = transfer;
  const key = transferKey(transferId, length);
  saving = saving
    .then(() => saveProgress({ key, transferId, length, info, received, updatedAt: Date.now() }, chunk))
    .catch(() => {});
}

async function start(packet: Packet): Promise<void> {
  save();
  await saving;
  const next = new Assembler(packet.transferId, packet.length);
  try {
    for (const { esis, symbols } of await loadChunks(transferKey(packet.transferId, packet.length))) {
      esis.forEach((esi, i) => next.addOne(esi, symbols.subarray(i * SYMBOL_SIZE, (i + 1) * SYMBOL_SIZE)));
    }
  } catch {
    // Private windows may refuse IndexedDB. Start from zero then.
  }
  current = next;
  restored = saved = next.received;
  report(true);
}

async function handle(packets: Packet[]): Promise<void> {
  for (const packet of packets) {
    if (finished || !Assembler.accepts(packet)) continue;
    if (!current?.matches(packet)) {
      if (current && performance.now() - lastPacketAt < SWITCH_AFTER_MS) {
        reply({ type: 'other-transfer' });
        continue;
      }
      await start(packet);
    }
    lastPacketAt = performance.now();
    current!.add(packet.esi, packet.symbols);
    if (current!.isTooNew) {
      finished = true;
      reply({ type: 'too-new' });
      return;
    }
    if (current!.ready) await finish(current!);
  }
  report();
}

async function finish(transfer: Assembler): Promise<void> {
  report(true);
  reply({ type: 'rebuilding' });
  let container: Uint8Array<ArrayBuffer> | null;
  try {
    container = transfer.rebuild(codec);
  } catch {
    // A trap leaves the instance unusable, so replace it and collect a bit more.
    codec = await Codec.load(module);
    container = null;
  }
  if (!container) return;

  const result = await unpackContainer(container, packerModule);
  const key = transferKey(transfer.transferId, transfer.length);
  if (typeof result === 'string') {
    // Something slipped past the checksums. Nothing here can be trusted any more.
    current = undefined;
    await saving;
    await deleteTransfer(key).catch(() => {});
    reply({ type: 'damaged' });
    return;
  }
  finished = true;
  reply({ type: 'done', info: result.info, file: result.file.buffer }, [result.file.buffer]);
  await saving;
  await deleteTransfer(key).catch(() => {});
}

/** Shows up on the page as an error of this worker. What was received stays on disk. */
function giveUp(error: unknown): void {
  save();
  finished = true;
  reportError(error);
}

scope.onmessage = async ({ data }: MessageEvent<AssembleRequest>) => {
  if (data.type === 'save') {
    save();
    return;
  }
  module = data.module;
  const ready = Codec.load(module).then((loaded) => {
    codec = loaded;
  });
  queue = ready;
  for (const port of data.ports) {
    port.onmessage = ({ data: packets }: MessageEvent<Packet[]>) => {
      queue = queue.then(() => handle(packets)).catch(giveUp);
    };
  }
  setInterval(save, SAVE_EVERY_MS);
};
