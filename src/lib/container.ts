/**
 * What is actually sent: the file, compressed when that helps, behind a small
 * header.
 *
 * ```text
 * 0      container version
 * 1      0 = stored, 1 = deflate
 * 2..4   length of the JSON part, big endian
 * 4..36  SHA-256 of the original file
 * 36..   JSON { n: name, t: type, s: size }, then the file bytes
 * ```
 *
 * The JSON always fits into the first symbol, so the receiver can show the file
 * name long before the transfer ends.
 */

import { SYMBOL_SIZE } from './codec/codec.ts';

export const MAX_FILE_SIZE = 10 * 1024 * 1024;

const VERSION = 1;
const FIXED = 36;
const MAX_META = SYMBOL_SIZE - FIXED;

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
}

export type UnpackError = 'format' | 'checksum';

export async function packContainer(info: FileInfo, file: Uint8Array<ArrayBuffer>): Promise<Container> {
  const deflated = await pipe(file, new CompressionStream('deflate-raw'));
  // Inflating costs the receiver time, so a tiny gain is not worth it.
  const compressed = deflated.length < file.length * 0.98;
  const body = compressed ? deflated : file;
  const meta = encodeMeta({ ...info, size: file.length });

  const bytes = new Uint8Array(FIXED + meta.length + body.length);
  bytes[0] = VERSION;
  bytes[1] = compressed ? 1 : 0;
  new DataView(bytes.buffer).setUint16(2, meta.length);
  bytes.set(await sha256(file), 4);
  bytes.set(meta, FIXED);
  bytes.set(body, FIXED + meta.length);

  // The id comes from the content, so sending the same file again continues a
  // transfer that was cut short.
  const digest = await sha256(bytes);
  const transferId = new DataView(digest.buffer).getUint32(0);
  return { bytes, transferId, info, compressed };
}

/** Reads name, type and size from the first symbol. */
export function readInfo(start: Uint8Array): FileInfo | null {
  if (start.length < FIXED || start[0] !== VERSION) return null;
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
): Promise<{ info: FileInfo; file: Uint8Array<ArrayBuffer> } | UnpackError> {
  const info = readInfo(bytes);
  if (!info || info.size > MAX_FILE_SIZE) return 'format';
  const body = bytes.subarray(FIXED + ((bytes[2] << 8) | bytes[3]));
  let file: Uint8Array<ArrayBuffer>;
  try {
    file = bytes[1] === 1 ? await pipe(body, new DecompressionStream('deflate-raw'), info.size) : body.slice();
  } catch {
    return 'checksum';
  }
  if (file.length !== info.size) return 'checksum';
  const [expected, actual] = [bytes.subarray(4, FIXED), await sha256(file)];
  return actual.every((byte, i) => byte === expected[i]) ? { info, file } : 'checksum';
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
