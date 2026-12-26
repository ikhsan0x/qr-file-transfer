/** Keeps unfinished transfers in IndexedDB, so a closed tab loses nothing. */

import type { FileInfo } from './container.ts';

export interface SavedTransfer {
  key: string;
  transferId: number;
  length: number;
  info: FileInfo | null;
  received: number;
  updatedAt: number;
}

export interface Chunk {
  esis: Uint32Array<ArrayBuffer>;
  symbols: Uint8Array<ArrayBuffer>;
}

const DATABASE = 'qr-file-transfer';
const KEEP_DAYS = 7;

export function transferKey(transferId: number, length: number): string {
  return `${transferId.toString(16).padStart(8, '0')}-${length}`;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let opening: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  opening ??= (() => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('transfers', { keyPath: 'key' });
      request.result.createObjectStore('chunks', { autoIncrement: true }).createIndex('key', 'key');
    };
    return done(request);
  })();
  return opening;
}

export async function listTransfers(): Promise<SavedTransfer[]> {
  const db = await database();
  const all: SavedTransfer[] = await done(db.transaction('transfers').objectStore('transfers').getAll());
  const oldest = Date.now() - KEEP_DAYS * 86_400_000;
  const fresh = all.filter((transfer) => transfer.updatedAt >= oldest);
  await Promise.all(all.filter((transfer) => transfer.updatedAt < oldest).map(({ key }) => deleteTransfer(key)));
  return fresh.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Adds new symbols and updates the summary in one transaction. */
export async function saveProgress(transfer: SavedTransfer, chunk: Chunk): Promise<void> {
  const db = await database();
  const transaction = db.transaction(['transfers', 'chunks'], 'readwrite');
  transaction.objectStore('transfers').put(transfer);
  transaction.objectStore('chunks').add({ key: transfer.key, ...chunk });
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function loadChunks(key: string): Promise<Chunk[]> {
  const db = await database();
  return done(db.transaction('chunks').objectStore('chunks').index('key').getAll(key));
}

export async function deleteTransfer(key: string): Promise<void> {
  const db = await database();
  const transaction = db.transaction(['transfers', 'chunks'], 'readwrite');
  transaction.objectStore('transfers').delete(key);
  const chunks = transaction.objectStore('chunks');
  const keys = await done(chunks.index('key').getAllKeys(key));
  for (const chunk of keys) chunks.delete(chunk);
}
