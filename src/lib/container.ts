/**
 * What is actually sent: the file, compressed when that helps, behind a small
 * header.
 *
 * ```text
 * 0      container version, see OLDEST and NEWEST
 * 1      0 = stored, 1 = deflate, 2 = packed by the crate in packer/
 * 2..4   length of the JSON part, big endian
 * 4..36  SHA-256 of the original file
 * 36..   JSON { n: name, t: type, s: size }, then the file bytes
 * ```
 *
 * The JSON always fits into the first symbol, so the receiver can show the file
 * name long before the transfer ends.
 */

import { SYMBOL_SIZE } from './codec/codec.ts';
import { pack, unpack } from './packer/packer.ts';

/** Most bytes that are sent, after compression. */
export const MAX_SENT_SIZE = 10 * 1024 * 1024;
/**
 * Largest original file. Both devices hold it in memory several times: 50 MB take up
 * to 630 MB, twice as much may be too much for older phones. This also bounds what a
 * hostile sender can make a receiver unpack.
 */
export const MAX_FILE_SIZE = 50 * 1024 * 1024;

/**
 * A receiver may still have an older version of this page stored for offline use.
 * It only knows version 1, which is therefore used whenever it can hold the file:
 * stored or deflate, and an original of up to 10 MB.
 */
const OLDEST = 1;
const NEWEST = 2;

const STORED = 0;
const DEFLATE = 1;
const PACKED = 2;

const FIXED = 36;
const MAX_META = SYMBOL_SIZE - FIXED;

/** A smaller gain does not shorten the transfer noticeably, but shuts out older receivers. */
const worthwhileGain = (bytes: number) => Math.max(4096, bytes / 100);

export interface FileInfo {
  name: string;
  type: string;
  size: number;
}

export interface Container {
  bytes: Uint8Array<ArrayBuffer>;
  transferId: number;
  info: FileInfo;
  compressed: boolean;
  /** Receivers with the first version of this page cannot read it. */
  needsUpdate: boolean;
}

export type UnpackError = 'format' | 'checksum';

/** Compiled `packer.wasm`, fetched only when a file needs it. */
export type LoadPacker = () => Promise<WebAssembly.Module>;

/** Thrown when a file is too large to be sent. */
export class TooLarge extends Error {
  /** Bytes that are left after compression, when it came to that. */
  readonly sent: number | undefined;

  constructor(sent?: number) {
    super('The file is too large');
    this.sent = sent;
  }
}

/** Without `loadPacker` only deflate is tried. */
export async function packContainer(
  info: FileInfo,
  file: Uint8Array<ArrayBuffer>,
  loadPacker?: LoadPacker,
): Promise<Container> {
  if (file.length > MAX_FILE_SIZE) throw new TooLarge();
  const hash = await sha256(file);
  const { method, body } = await compress(file, hash, loadPacker);
  if (body.length > MAX_SENT_SIZE) throw new TooLarge(body.length);
  const needsUpdate = method === PACKED || file.length > MAX_SENT_SIZE;
  const meta = encodeMeta({ ...info, size: file.length });

  const bytes = new Uint8Array(FIXED + meta.length + body.length);
  bytes[0] = needsUpdate ? 2 : 1;
  bytes[1] = method;
  new DataView(bytes.buffer).setUint16(2, meta.length);
  bytes.set(hash, 4);
  bytes.set(meta, FIXED);
  bytes.set(body, FIXED + meta.length);

  // The id comes from the content, so sending the same file again continues a
  // transfer that was cut short.
  const digest = await sha256(bytes);
  const transferId = new DataView(digest.buffer).getUint32(0);
  return { bytes, transferId, info, compressed: method !== STORED, needsUpdate };
}

/** Picks the smallest form that is worth the time. */
async function compress(
  file: Uint8Array<ArrayBuffer>,
  hash: Uint8Array,
  loadPacker?: LoadPacker,
): Promise<{ method: number; body: Uint8Array<ArrayBuffer> }> {
  const deflated = await pipe(file, new CompressionStream('deflate-raw'));
  // Inflating costs the receiver time, so a tiny gain is not worth it.
  const simple =
    deflated.length < file.length * 0.98 ? { method: DEFLATE, body: deflated } : { method: STORED, body: file };
  const enough = simple.body.length - worthwhileGain(simple.body.length);
  if (!loadPacker || enough <= 0) return simple;
  try {
    const packer = await loadPacker();
    const packed = await pack(packer, file, simple.body.length, MAX_SENT_SIZE);
    if (!packed || packed.length > enough) return simple;
    // The receiver runs the same WebAssembly, so what works here works there.
    const restored = await unpack(packer, packed, file.length);
    if (restored && isEqual(await sha256(restored), hash)) return { method: PACKED, body: packed };
    console.error('The packed file could not be restored, sending it with deflate');
  } catch (error) {
    // Not enough memory, or a file that the packer trips over.
    console.error(error);
  }
  return simple;
}

/** Whether these first bytes come from a sender with a newer version of this page. */
export function isFromNewerSender(start: Uint8Array): boolean {
  return start[0] > NEWEST;
}

/** Reads name, type and size from the first symbol. */
export function readInfo(start: Uint8Array): FileInfo | null {
  if (start.length < FIXED || start[0] < OLDEST || start[0] > NEWEST) return null;
  const length = (start[2] << 8) | start[3];
  if (length > MAX_META || start.length < FIXED + length) return null;
  try {
    const { n, t, s } = JSON.parse(new TextDecoder().decode(start.subarray(FIXED, FIXED + length)));
    if (typeof n !== 'string' || typeof t !== 'string' || typeof s !== 'number') return null;
    return { name: safeName(n), type: t, size: s };
  } catch {
    return null;
  }
}

export async function unpackContainer(
  bytes: Uint8Array<ArrayBuffer>,
  loadPacker: LoadPacker,
): Promise<{ info: FileInfo; file: Uint8Array<ArrayBuffer> } | UnpackError> {
  const info = readInfo(bytes);
  if (!info || info.size > MAX_FILE_SIZE) return 'format';
  const body = bytes.subarray(FIXED + ((bytes[2] << 8) | bytes[3]));
  const file = await decompress(bytes[1], body, info.size, loadPacker);
  if (file?.length !== info.size) return 'checksum';
  return isEqual(await sha256(file), bytes.subarray(4, FIXED)) ? { info, file } : 'checksum';
}

/** Never produces more than `size` bytes. Returns null for damaged data. */
async function decompress(
  method: number,
  body: Uint8Array<ArrayBuffer>,
  size: number,
  loadPacker: LoadPacker,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (method === STORED) return body.slice();
  // Loading may fail for its own reasons, which must not count as damage.
  const packer = method === PACKED ? await loadPacker() : undefined;
  try {
    return packer
      ? await unpack(packer, body, size)
      : await pipe(body, new DecompressionStream('deflate-raw'), size);
  } catch {
    return null;
  }
}

function encodeMeta(info: FileInfo): Uint8Array {
  const encoder = new TextEncoder();
  let { name } = info;
  for (;;) {
    const meta = encoder.encode(JSON.stringify({ n: name, t: info.type.slice(0, 100), s: info.size }));
    if (meta.length <= MAX_META) return meta;
    // Shorten the middle and keep the extension.
    const letters = [...name];
    const cut = Math.max(1, Math.ceil((meta.length - MAX_META) / 4));
    const tail = Math.min(12, letters.length >> 1);
    const head = Math.max(0, letters.length - tail - cut);
    name = letters.slice(0, head).join('') + letters.slice(letters.length - tail).join('');
  }
}

/** Keeps only the last path part and drops characters that file systems reject. */
function safeName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? '';
  const clean = last.replace(/[\u0000-\u001f\u007f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return clean && !/^\.+$/.test(clean) ? clean : 'file';
}

function isEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/** Runs bytes through a (de)compressor and stops once `limit` is passed. */
async function pipe(
  bytes: Uint8Array<ArrayBuffer>,
  transform: CompressionStream | DecompressionStream,
  limit = Infinity,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new Error('Decompressed data is larger than announced');
    }
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
