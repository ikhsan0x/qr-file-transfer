/**
 * Stronger compression than the browser's own, from the crate in `packer/`.
 *
 * Every call uses a fresh instance and drops it afterwards. That is how its
 * memory is given back, and a file that crashes it cannot harm the next one.
 */

interface Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  mem_alloc(length: number): number;
  file_pack(file: number, length: number, rival: number, limit: number, outLength: number): number;
  file_unpack(packed: number, length: number, size: number, outLength: number): number;
}

/**
 * The crate is built for WASI because Lepton asks for the time, which plain
 * WebAssembly answers with a crash. Nothing it does here depends on the answers,
 * so every call reports success and changes nothing.
 */
const WASI_CALLS = [
  'clock_time_get',
  'environ_get',
  'environ_sizes_get',
  'fd_write',
  'proc_exit',
  'random_get',
  'sched_yield',
];
const wasi = Object.fromEntries(WASI_CALLS.map((name) => [name, () => 0]));

/** Hands `input` to `call` and copies the result out, null when there is none. */
async function run(
  module: WebAssembly.Module,
  input: Uint8Array,
  call: (wasm: Exports, input: number, outLength: number) => number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi });
  const wasm = instance.exports as unknown as Exports;
  wasm._initialize();
  const outLength = wasm.mem_alloc(4);
  const pointer = wasm.mem_alloc(input.length);
  if (!pointer) throw new Error('Not enough memory');
  new Uint8Array(wasm.memory.buffer).set(input, pointer);
  const result = call(wasm, pointer, outLength) >>> 0;
  if (!result) return null;
  const length = new DataView(wasm.memory.buffer).getUint32(outLength, true);
  return new Uint8Array(wasm.memory.buffer as ArrayBuffer).slice(result, result + length);
}

/**
 * Packs a file. Returns null when that would not make sending it faster than
 * `rival` bytes, or when it stays far above `limit` bytes.
 */
export function pack(
  module: WebAssembly.Module,
  file: Uint8Array,
  rival: number,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  return run(module, file, (wasm, pointer, out) => wasm.file_pack(pointer, file.length, rival, limit, out));
}

/** Restores a file of exactly `size` bytes, or returns null for damaged data. */
export function unpack(
  module: WebAssembly.Module,
  packed: Uint8Array,
  size: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  return run(module, packed, (wasm, pointer, out) => wasm.file_unpack(pointer, packed.length, size, out));
}
