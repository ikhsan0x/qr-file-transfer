/** Reads one camera frame at a time. Several of these run side by side. */

import { Codec, type GridPosition, type Packet } from '../lib/codec/codec.ts';
import type { Quad, Rect } from '../lib/geometry.ts';
import { Scanner } from '../lib/scanner.ts';
import type { WorkerScope } from '../lib/worker-scope.ts';

export type ScanRequest =
  | { type: 'open'; zxing: WebAssembly.Module; codec: WebAssembly.Module; packets: MessagePort }
  | { type: 'frame'; frame: VideoFrame | ImageBitmap; crop: Rect | null };

export interface SeenCode {
  corners: Quad;
  grid: GridPosition;
  packetBytes: number;
}

export type ScanReply = { type: 'ready' } | { type: 'scanned'; codes: SeenCode[]; milliseconds: number };

const scope = self as unknown as WorkerScope<ScanRequest, ScanReply>;
let scanner: Scanner;
let codec: Codec;
let packets: MessagePort;
let context: OffscreenCanvasRenderingContext2D | undefined;
/** Formats whose first plane is plain 8 bit brightness. */
const PLANAR = new Set(['I420', 'I420A', 'I422', 'I444', 'NV12']);
let planarWorks = true;

/** Fills the codec's picture memory with the brightness of the frame. */
async function loadFrame(frame: VideoFrame | ImageBitmap, crop: Rect): Promise<void> {
  if (planarWorks && 'copyTo' in frame && frame.format && PLANAR.has(frame.format)) {
    try {
      // Crops are given in display pixels, copyTo wants coded pixels. A frame that
      // still has to be rotated or scaled for display takes the slower way below.
      const visible = frame.visibleRect!;
      const { rotation = 0, flip = false } = frame as { rotation?: number; flip?: boolean };
      const upright = rotation === 0 && !flip;
      if (upright && visible.width === frame.displayWidth && visible.height === frame.displayHeight) {
        const rect = { x: visible.x + crop.x, y: visible.y + crop.y, width: crop.width, height: crop.height };
        const picture = codec.picture(frame.allocationSize({ rect }));
        const [luma] = await frame.copyTo(picture, { rect });
        if (luma.offset === 0 && luma.stride === crop.width) return;
      }
    } catch {
      planarWorks = false;
    }
  }

  if (!context || context.canvas.width < crop.width || context.canvas.height < crop.height) {
    context = new OffscreenCanvas(crop.width, crop.height).getContext('2d', {
      willReadFrequently: true,
      alpha: false,
    })!;
  }
  const { x, y, width, height } = crop;
  context.drawImage(frame, x, y, width, height, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const picture = codec.picture(width * height);
  for (let i = 0, at = 0; i < picture.length; i++, at += 4) {
    picture[i] = (data[at] * 77 + data[at + 1] * 150 + data[at + 2] * 29) >> 8;
  }
}

function frameSize(frame: VideoFrame | ImageBitmap): [number, number] {
  return 'displayWidth' in frame ? [frame.displayWidth, frame.displayHeight] : [frame.width, frame.height];
}

async function scan(frame: VideoFrame | ImageBitmap, requested: Rect | null): Promise<void> {
  const start = performance.now();
  const codes: SeenCode[] = [];
  const valid: Packet[] = [];
  try {
    const [frameWidth, frameHeight] = frameSize(frame);
    const crop = requested ?? { x: 0, y: 0, width: frameWidth & ~1, height: frameHeight & ~1 };
    await loadFrame(frame, crop);
    const picture = codec.sharpen(crop.width, crop.height);
    for (const { bytes, corners } of scanner.scan(picture, crop.width, crop.height)) {
      const packet = codec.openPacket(bytes);
      if (!packet) continue;
      valid.push(packet);
      codes.push({
        corners: corners.map(({ x, y }) => ({ x: x + crop.x, y: y + crop.y })) as Quad,
        grid: packet.grid,
        packetBytes: bytes.length,
      });
    }
  } finally {
    frame.close();
    if (valid.length) {
      packets.postMessage(
        valid,
        valid.map((packet) => packet.symbols.buffer),
      );
    }
    scope.postMessage({ type: 'scanned', codes, milliseconds: performance.now() - start });
  }
}

scope.onmessage = async ({ data }: MessageEvent<ScanRequest>) => {
  if (data.type === 'frame') {
    await scan(data.frame, data.crop);
    return;
  }
  packets = data.packets;
  [scanner, codec] = await Promise.all([Scanner.load(data.zxing), Codec.load(data.codec)]);
  scope.postMessage({ type: 'ready' });
};
