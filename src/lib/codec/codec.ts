/** Typed access to the WebAssembly codec in `codec/`. */

interface Exports {
  memory: WebAssembly.Memory;
  mem_alloc(length: number): number;
  mem_free(pointer: number, length: number): void;
  symbol_size(): number;
  header_size(): number;
  qr_capacity(version: number): number;
  sender_new(container: number, length: number, transferId: number): number;
  sender_free(sender: number): void;
  sender_packet(sender: number, esi: number, perCode: number, grid: number, out: number): void;
  sender_paint(
    sender: number,
    version: number,
    esi: number,
    perCode: number,
    grid: number,
    canvas: number,
    canvasLength: number,
    stride: number,
    left: number,
    top: number,
  ): void;
  qr_paint(version: number, payload: number, length: number, canvas: number): void;
  image_sharpen(input: number, output: number, width: number, height: number, radius: number): void;
  packet_open(packet: number, length: number, out: number): number;
  receiver_rebuild(length: number, esis: number, symbols: number, count: number, out: number): number;
}

/** Bytes in one RaptorQ symbol. Must match `SYMBOL` in the Rust crate. */
export const SYMBOL_SIZE = 568;
export const HEADER_SIZE = 16;
/**
 * Distance in pixels at which the sharpening filter compares. Three works for
 * every speed level, see docs/MEASUREMENTS.md.
 */
const SHARPEN_RADIUS = 3;

/** Encoding symbol ids are 24 bits wide. */
export const MAX_ESI = 0xff_ffff;

export interface GridPosition {
  columns: number;
  rows: number;
  index: number;
}

export interface Packet {
  grid: GridPosition;
  transferId: number;
  /** Container length in bytes. */
  length: number;
  /** Id of the first symbol, the others follow in order. */
  esi: number;
  symbols: Uint8Array<ArrayBuffer>;
}

export function packGrid({ columns, rows, index }: GridPosition): number {
  return ((columns - 1) << 6) | ((rows - 1) << 4) | index;
}

function unpackGrid(value: number): GridPosition {
  return { columns: (value >> 6) + 1, rows: ((value >> 4) & 3) + 1, index: value & 15 };
}

/** Symbols needed for a container, before the usual overhead of two. */
export function symbolCount(length: number): number {
  return Math.max(1, Math.ceil(length / SYMBOL_SIZE));
}

export class Codec {
  readonly #wasm: Exports;
  readonly #packet: number;
  readonly #header: number;
  #picture = 0;
  #sharpened = 0;
  #pictureBytes = 0;

  constructor(instance: WebAssembly.Instance) {
    this.#wasm = instance.exports as unknown as Exports;
    if (this.#wasm.symbol_size() !== SYMBOL_SIZE || this.#wasm.header_size() !== HEADER_SIZE) {
      throw new Error('codec.wasm does not match codec.ts, run "npm run build:wasm"');
    }
    this.#packet = this.#wasm.mem_alloc(4096);
    this.#header = this.#wasm.mem_alloc(16);
  }

  static async load(module: WebAssembly.Module): Promise<Codec> {
    return new Codec(await WebAssembly.instantiate(module, {}));
  }

  capacity(version: number): number {
    return this.#wasm.qr_capacity(version);
  }

  createSender(container: Uint8Array, transferId: number): PacketSender {
    const pointer = this.#copyIn(container);
    const sender = this.#wasm.sender_new(pointer, container.length, transferId);
    this.#wasm.mem_free(pointer, container.length);
    return new PacketSender(this.#wasm, sender);
  }

  /** Draws a plain QR code with a short text, one pixel per module. */
  textCode(text: string): ImageData {
    const bytes = new TextEncoder().encode(text);
    let version = 1;
    while (this.capacity(version) < bytes.length) {
      if (++version > 40) throw new Error('Text is too long for a QR code');
    }
    const side = version * 4 + 17;
    const size = side * side * 4;
    const payload = this.#copyIn(bytes);
    const canvas = this.#wasm.mem_alloc(size);
    this.#wasm.qr_paint(version, payload, bytes.length, canvas);
    const pixels = new Uint8ClampedArray(this.#wasm.memory.buffer).slice(canvas, canvas + size);
    this.#wasm.mem_free(canvas, size);
    this.#wasm.mem_free(payload, bytes.length);
    return new ImageData(pixels, side, side);
  }

  /** Memory for a camera picture. Valid until the next call of any method. */
  picture(bytes: number): Uint8Array<ArrayBuffer> {
    if (bytes > this.#pictureBytes) {
      if (this.#pictureBytes) {
        this.#wasm.mem_free(this.#picture, this.#pictureBytes);
        this.#wasm.mem_free(this.#sharpened, this.#pictureBytes);
      }
      this.#picture = this.#wasm.mem_alloc(bytes);
      this.#sharpened = this.#wasm.mem_alloc(bytes);
      this.#pictureBytes = bytes;
    }
    return new Uint8Array(this.#wasm.memory.buffer as ArrayBuffer, this.#picture, bytes);
  }

  /** Sharpens the brightness values in `picture()` for the QR reader. */
  sharpen(width: number, height: number): Uint8Array {
    this.#wasm.image_sharpen(this.#picture, this.#sharpened, width, height, SHARPEN_RADIUS);
    return new Uint8Array(this.#wasm.memory.buffer, this.#sharpened, width * height);
  }

  /** Checks one scanned QR payload. Returns null for foreign or damaged data. */
  openPacket(bytes: Uint8Array): Packet | null {
    if (bytes.length < HEADER_SIZE + SYMBOL_SIZE || bytes.length > 4096) return null;
    const heap = new Uint8Array(this.#wasm.memory.buffer);
    heap.set(bytes, this.#packet);
    if (!this.#wasm.packet_open(this.#packet, bytes.length, this.#header)) return null;
    const [grid, transferId, length, esi] = new Uint32Array(this.#wasm.memory.buffer, this.#header, 4);
    return {
      grid: unpackGrid(grid),
      transferId,
      length,
      esi,
      symbols: heap.slice(this.#packet + HEADER_SIZE, this.#packet + bytes.length),
    };
  }

  /** Rebuilds the container, or returns null when more symbols are needed. */
  rebuild(length: number, esis: Uint32Array, symbols: Uint8Array): Uint8Array<ArrayBuffer> | null {
    const wasm = this.#wasm;
    const esiBytes = new Uint8Array(esis.buffer, esis.byteOffset, esis.byteLength);
    const esiPointer = this.#copyIn(esiBytes);
    const symbolPointer = this.#copyIn(symbols);
    const out = wasm.mem_alloc(length);
    const ok = wasm.receiver_rebuild(length, esiPointer, symbolPointer, esis.length, out);
    const result = ok ? new Uint8Array(wasm.memory.buffer).slice(out, out + length) : null;
    wasm.mem_free(out, length);
    wasm.mem_free(symbolPointer, symbols.length);
    wasm.mem_free(esiPointer, esiBytes.length);
    return result;
  }

  #copyIn(bytes: Uint8Array): number {
    const pointer = this.#wasm.mem_alloc(bytes.length);
    new Uint8Array(this.#wasm.memory.buffer).set(bytes, pointer);
    return pointer;
  }
}

/** Produces packets for one container. */
export class PacketSender {
  readonly #wasm: Exports;
  readonly #sender: number;
  #canvas = 0;
  #canvasBytes = 0;

  constructor(wasm: Exports, sender: number) {
    this.#wasm = wasm;
    this.#sender = sender;
  }

  packet(esi: number, perCode: number, grid: GridPosition): Uint8Array<ArrayBuffer> {
    const length = HEADER_SIZE + perCode * SYMBOL_SIZE;
    const pointer = this.#wasm.mem_alloc(length);
    this.#wasm.sender_packet(this.#sender, esi, perCode, packGrid(grid), pointer);
    const packet = new Uint8Array(this.#wasm.memory.buffer).slice(pointer, pointer + length);
    this.#wasm.mem_free(pointer, length);
    return packet;
  }

  /** Clears the shared canvas and returns its size in pixels, one per module. */
  beginFrame(width: number, height: number): void {
    const bytes = width * height * 4;
    if (bytes !== this.#canvasBytes) {
      if (this.#canvasBytes) this.#wasm.mem_free(this.#canvas, this.#canvasBytes);
      this.#canvas = this.#wasm.mem_alloc(bytes);
      this.#canvasBytes = bytes;
    }
    new Uint8Array(this.#wasm.memory.buffer).fill(255, this.#canvas, this.#canvas + bytes);
  }

  paint(
    version: number,
    esi: number,
    perCode: number,
    grid: GridPosition,
    stride: number,
    left: number,
    top: number,
  ): void {
    this.#wasm.sender_paint(
      this.#sender,
      version,
      esi,
      perCode,
      packGrid(grid),
      this.#canvas,
      this.#canvasBytes / 4,
      stride,
      left,
      top,
    );
  }

  endFrame(target: Uint8ClampedArray): void {
    target.set(new Uint8Array(this.#wasm.memory.buffer, this.#canvas, this.#canvasBytes));
  }

  free(): void {
    if (this.#canvasBytes) this.#wasm.mem_free(this.#canvas, this.#canvasBytes);
    this.#canvasBytes = 0;
    this.#wasm.sender_free(this.#sender);
  }
}
