/**
 * Collects symbols from any mix of codes, in any order, until the file can be
 * rebuilt. Has no browser dependencies apart from WebAssembly, so the tests run
 * the same code as the page.
 */

import { MAX_ESI, symbolCount, SYMBOL_SIZE, type Codec, type Packet } from './codec/codec.ts';
import { isFromNewerSender, MAX_SENT_SIZE, readInfo, type FileInfo } from './container.ts';

/** Largest container a correct sender can produce. */
const MAX_LENGTH = MAX_SENT_SIZE + SYMBOL_SIZE;

/**
 * With two symbols more than the minimum, RaptorQ fails about once in a million
 * tries. Small files try earlier because an attempt costs next to nothing.
 */
const OVERHEAD = 2;
const TRY_EARLY_BELOW = 2000;

export class Assembler {
  readonly transferId: number;
  readonly length: number;
  /** Symbols in the container. Any set of about this many rebuilds it. */
  readonly needed: number;
  received = 0;
  duplicates = 0;
  info: FileInfo | null = null;
  /** The sender uses a format that this version of the page does not know. */
  isTooNew = false;

  readonly #seen = new Uint8Array((MAX_ESI + 1) / 8);
  #esis: Uint32Array<ArrayBuffer>;
  #symbols: Uint8Array<ArrayBuffer>;
  #nextTry: number;

  constructor(transferId: number, length: number) {
    this.transferId = transferId;
    this.length = length;
    this.needed = symbolCount(length);
    const room = this.needed + 64;
    this.#esis = new Uint32Array(room);
    this.#symbols = new Uint8Array(room * SYMBOL_SIZE);
    this.#nextTry = this.needed < TRY_EARLY_BELOW ? this.needed : this.needed + OVERHEAD;
  }

  static accepts(packet: Packet): boolean {
    return packet.length > 0 && packet.length <= MAX_LENGTH;
  }

  matches(packet: Packet): boolean {
    return packet.transferId === this.transferId && packet.length === this.length;
  }

  /** Adds consecutive symbols. Returns how many were new. */
  add(first: number, symbols: Uint8Array): number {
    let added = 0;
    for (let at = 0, esi = first; at + SYMBOL_SIZE <= symbols.length; at += SYMBOL_SIZE, esi++) {
      if (this.addOne(esi, symbols.subarray(at, at + SYMBOL_SIZE))) added++;
      else this.duplicates++;
    }
    return added;
  }

  addOne(esi: number, symbol: Uint8Array): boolean {
    const bit = 1 << (esi & 7);
    if (esi > MAX_ESI || this.#seen[esi >> 3] & bit) return false;
    this.#seen[esi >> 3] |= bit;
    if (this.received === this.#esis.length) this.#grow();
    this.#esis[this.received] = esi;
    this.#symbols.set(symbol, this.received * SYMBOL_SIZE);
    this.received++;
    if (esi === 0) {
      this.info ??= readInfo(symbol);
      this.isTooNew = isFromNewerSender(symbol);
    }
    return true;
  }

  /** Symbols added since an earlier count, for saving. */
  since(from: number): { esis: Uint32Array<ArrayBuffer>; symbols: Uint8Array<ArrayBuffer> } {
    return {
      esis: this.#esis.slice(from, this.received),
      symbols: this.#symbols.slice(from * SYMBOL_SIZE, this.received * SYMBOL_SIZE),
    };
  }

  get ready(): boolean {
    return this.received >= this.#nextTry;
  }

  /** Tries to rebuild the container. After a failed try it waits for one more symbol. */
  rebuild(codec: Codec): Uint8Array<ArrayBuffer> | null {
    // Stays in place if the call throws, for example when memory runs out.
    this.#nextTry = this.received + 32;
    const container = codec.rebuild(
      this.length,
      this.#esis.subarray(0, this.received),
      this.#symbols.subarray(0, this.received * SYMBOL_SIZE),
    );
    if (!container) this.#nextTry = this.received + 1;
    return container;
  }

  #grow(): void {
    const room = this.#esis.length + 1024;
    const esis = new Uint32Array(room);
    esis.set(this.#esis);
    const symbols = new Uint8Array(room * SYMBOL_SIZE);
    symbols.set(this.#symbols);
    this.#esis = esis;
    this.#symbols = symbols;
  }
}
