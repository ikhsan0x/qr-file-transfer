/** Packs the file and draws frames ahead of time, away from the UI thread. */

import { Codec, type PacketSender } from '../lib/codec/codec.ts';
import { packContainer, TooLarge, type FileInfo } from '../lib/container.ts';
import { packerModule } from '../lib/modules.ts';
import { cellsFor, chooseLayout, GAP, Schedule, type Layout, type Level } from '../lib/profiles.ts';
import type { WorkerScope } from '../lib/worker-scope.ts';

export type SenderRequest =
  | { type: 'open'; module: WebAssembly.Module; file: File }
  | { type: 'layout'; level: Level; aspect: number }
  | { type: 'draw'; buffer?: ArrayBuffer };

export type SenderReply =
  | { type: 'ready'; info: FileInfo; containerLength: number; compressed: boolean; needsUpdate: boolean }
  | { type: 'layout'; layout: Layout; cells: number; generation: number }
  | { type: 'frame'; image: ImageData; generation: number }
  | { type: 'too-large'; sent: number | undefined }
  | { type: 'error'; message: string };

const scope = self as unknown as WorkerScope<SenderRequest, SenderReply>;
const reply = (message: SenderReply, transfer: Transferable[] = []) => scope.postMessage(message, transfer);

let sender: PacketSender;
let schedule: Schedule;
let containerLength = 0;
let level: Level;
let layout: Layout | undefined;
let generation = 0;

async function open(module: WebAssembly.Module, file: File): Promise<void> {
  const info = { name: file.name, type: file.type, size: file.size };
  const [codec, bytes] = await Promise.all([Codec.load(module), file.arrayBuffer()]);
  const container = await packContainer(info, new Uint8Array(bytes), packerModule);
  sender = codec.createSender(container.bytes, container.transferId);
  containerLength = container.bytes.length;
  schedule = new Schedule(containerLength);
  const { compressed, needsUpdate } = container;
  reply({ type: 'ready', info, containerLength, compressed, needsUpdate });
}

function draw(buffer?: ArrayBuffer): void {
  if (!layout) return;
  const { columns, rows, side, width, height } = layout;
  const bytes = width * height * 4;
  const pixels = new Uint8ClampedArray(buffer?.byteLength === bytes ? buffer : new ArrayBuffer(bytes));
  sender.beginFrame(width, height);
  for (let index = 0; index < columns * rows; index++) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    sender.paint(
      level.version,
      schedule.next(level.perCode),
      level.perCode,
      { columns, rows, index },
      width,
      GAP + column * (side + GAP),
      GAP + row * (side + GAP),
    );
  }
  sender.endFrame(pixels);
  const image = new ImageData(pixels, width, height);
  reply({ type: 'frame', image, generation }, [pixels.buffer]);
}

scope.onmessage = async ({ data }: MessageEvent<SenderRequest>) => {
  try {
    if (data.type === 'open') {
      await open(data.module, data.file);
    } else if (data.type === 'layout') {
      level = data.level;
      const cells = cellsFor(level, containerLength);
      layout = chooseLayout(level, cells, data.aspect);
      generation++;
      reply({ type: 'layout', layout, cells, generation });
    } else {
      draw(data.buffer);
    }
  } catch (error) {
    if (error instanceof TooLarge) reply({ type: 'too-large', sent: error.sent });
    else reply({ type: 'error', message: String(error) });
  }
};
