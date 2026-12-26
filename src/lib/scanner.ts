/** Reads QR codes straight from a grayscale image. */

import { prepareZXingModule, type ZXingReaderModule } from 'zxing-wasm/reader';
import type { Quad } from './geometry.ts';

export interface ScannedCode {
  bytes: Uint8Array<ArrayBuffer>;
  corners: Quad;
}

/**
 * The public `readBarcodes` takes RGBA pixels and converts them. These are the
 * same options in the numeric form that the module itself expects, so brightness
 * values can go in directly.
 */
const OPTIONS = {
  formats: 'QRCode',
  tryHarder: true,
  tryRotate: false,
  tryInvert: false,
  tryDownscale: false,
  tryDenoise: false,
  binarizer: 0,
  isPure: false,
  downscaleFactor: 3,
  downscaleThreshold: 500,
  minLineCount: 2,
  maxNumberOfSymbols: 16,
  validateOptionalChecksum: false,
  returnErrors: false,
  eanAddOnSymbol: 0,
  textMode: 0,
  characterSet: 0,
  tryCode39ExtendedMode: true,
} as unknown as Parameters<ZXingReaderModule['readBarcodesFromPixmap']>[3];

export class Scanner {
  readonly #zxing: ZXingReaderModule;
  #pointer = 0;
  #size = 0;

  constructor(zxing: ZXingReaderModule) {
    this.#zxing = zxing;
  }

  static async load(module: WebAssembly.Module): Promise<Scanner> {
    const zxing = await prepareZXingModule({
      overrides: {
        instantiateWasm(imports, done) {
          void WebAssembly.instantiate(module, imports).then((instance) => done(instance));
          return {};
        },
      },
      fireImmediately: true,
    });
    return new Scanner(zxing);
  }

  /** Scans a grayscale image. */
  scan(image: Uint8Array, width: number, height: number): ScannedCode[] {
    if (image.length > this.#size) {
      if (this.#pointer) this.#zxing._free(this.#pointer);
      this.#pointer = this.#zxing._malloc(image.length);
      this.#size = image.length;
    }
    this.#zxing.HEAPU8.set(image, this.#pointer);
    const found = this.#zxing.readBarcodesFromPixmap(this.#pointer, width, height, OPTIONS);
    const codes: ScannedCode[] = [];
    for (let i = 0; i < found.size(); i++) {
      const code = found.get(i);
      if (!code?.isValid) continue;
      const { topLeft, topRight, bottomRight, bottomLeft } = code.position;
      codes.push({
        bytes: new Uint8Array(code.bytes),
        corners: [topLeft, topRight, bottomRight, bottomLeft],
      });
    }
    (found as unknown as { delete?: () => void }).delete?.();
    return codes;
  }
}
