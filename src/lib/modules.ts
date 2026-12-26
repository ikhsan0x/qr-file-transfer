/** Compiles each WebAssembly file once. The page shares the first two with every worker. */

import readerUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import codecUrl from './codec/codec.wasm?url';
import packerUrl from './packer/packer.wasm?url';

const cache = new Map<string, Promise<WebAssembly.Module>>();

function compile(url: string): Promise<WebAssembly.Module> {
  let module = cache.get(url);
  if (!module) {
    // Works even when a host serves .wasm with the wrong content type.
    module = fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      return WebAssembly.compile(await response.arrayBuffer());
    });
    module.catch(() => cache.delete(url));
    cache.set(url, module);
  }
  return module;
}

export const codecModule = () => compile(codecUrl);
export const readerModule = () => compile(readerUrl);
/** Loaded by the workers themselves, because many files do not need it. */
export const packerModule = () => compile(packerUrl);
