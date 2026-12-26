/**
 * A pretend phone camera that films the sender's frames. film.ts turns the
 * pictures into a video that Chromium plays back as its webcam.
 *
 * Modelled: perspective, defocus, sensor noise, hand jitter, a screen that
 * redraws from top to bottom, slow liquid crystals, exposure time and a rolling
 * shutter. That last part matters most, because it mixes two codes in one shot.
 * Not modelled: autofocus hunting, moiré, reflections, automatic exposure.
 */

import type { PacketSender } from '../src/lib/codec/codec.ts';
import { GAP, type Layout, type Level, type Schedule } from '../src/lib/profiles.ts';

export interface CameraSettings {
  width: number;
  height: number;
  fps: number;
  /** Share of the picture that the grid fills. */
  fill: number;
  /** Defocus as the standard deviation in pixels. */
  blur: number;
  noise: number;
  /** Rotation in degrees and difference in size between the near and far edge. */
  rotation: number;
  tilt: number;
  /** Hand movement in pixels. */
  jitter: number;
  exposureMs: number;
  readoutMs: number;
  /** Time the screen takes to redraw from top to bottom, and to settle. */
  scanoutMs: number;
  settleMs: number;
}

/** A phone held at arm's length in front of a laptop, in ordinary light. */
export const PHONE_30: CameraSettings = {
  width: 1920,
  height: 1080,
  fps: 30,
  fill: 0.86,
  blur: 0.8,
  noise: 5,
  rotation: 2,
  tilt: 0.04,
  jitter: 1.5,
  exposureMs: 8,
  readoutMs: 14,
  scanoutMs: 16,
  settleMs: 6,
};

export const PHONE_60: CameraSettings = { ...PHONE_30, fps: 60, exposureMs: 6, readoutMs: 9 };

/** The same phone recording in 4K, which takes longer to read out. */
export const PHONE_4K: CameraSettings = {
  ...PHONE_30,
  width: 3840,
  height: 2160,
  blur: 1.3,
  jitter: 3,
  readoutMs: 20,
};

/** Dim light, a shaky hand and a slightly wrong focus. */
export const PHONE_DIM: CameraSettings = {
  ...PHONE_30,
  fill: 0.78,
  blur: 1.15,
  noise: 9,
  rotation: 5,
  tilt: 0.08,
  jitter: 5,
  exposureMs: 16,
  readoutMs: 18,
  settleMs: 8,
};

const SAMPLES = 12;

/** Small fast generator, so that every run films exactly the same thing. */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

export class Camera {
  readonly #settings: CameraSettings;
  /** For every pixel, the modules that its blurred footprint covers. */
  readonly #footprint: Uint32Array;
  readonly #gain: Uint8Array;
  readonly #noise: Int8Array;
  readonly #random: () => number;

  constructor(settings: CameraSettings, layout: Layout, seed = 1) {
    this.#settings = settings;
    this.#random = randomFrom(seed);
    const { width, height, fill, blur, rotation, tilt } = settings;
    const normal = () =>
      Math.sqrt(-2 * Math.log(1 - this.#random())) * Math.cos(2 * Math.PI * this.#random());

    const scale = Math.min(width / layout.width, height / layout.height) * fill;
    const angle = (rotation * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    // The last entry of the module map is the dark surface around the screen.
    const outside = layout.width * layout.height;
    const border = 6;

    // A handful of point sets is enough, neighbours never share one.
    const patterns = Array.from({ length: 64 }, () =>
      Array.from({ length: SAMPLES }, () => [
        this.#random() - 0.5 + normal() * blur,
        this.#random() - 0.5 + normal() * blur,
      ]),
    );

    this.#footprint = new Uint32Array(width * height * SAMPLES);
    this.#gain = new Uint8Array(width * height);
    let at = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pattern = patterns[(x * 7 + y * 13 + ((x * y) >> 5)) & 63];
        for (const [dx, dy] of pattern) {
          const px = x + dx - width / 2;
          const py = y + dy - height / 2;
          const w = (1 + (tilt * px) / width) * scale;
          const mx = Math.floor((px * cos + py * sin) / w + layout.width / 2);
          const my = Math.floor((-px * sin + py * cos) / w + layout.height / 2);
          const inside = mx >= 0 && my >= 0 && mx < layout.width && my < layout.height;
          const onScreen =
            mx >= -border && my >= -border && mx < layout.width + border && my < layout.height + border;
          this.#footprint[at++] = inside ? my * layout.width + mx : onScreen ? outside + 1 : outside;
        }
        // Lenses are darker towards the corners.
        const r2 = ((x - width / 2) / width) ** 2 + ((y - height / 2) / height) ** 2;
        this.#gain[y * width + x] = Math.round(190 * (1 - 0.45 * r2));
      }
    }
    this.#noise = Int8Array.from({ length: 1 << 20 }, () =>
      Math.max(-127, Math.min(127, Math.round(normal() * settings.noise))),
    );
  }

  /**
   * Takes one picture. `screen(n)` returns the modules of the n-th frame that
   * the sender shows, 1 for white.
   */
  shoot(time: number, framePeriod: number, screen: (frame: number) => Uint8Array): Uint8Array {
    const { width, height, exposureMs, readoutMs, scanoutMs, settleMs, jitter } = this.#settings;
    const luma = new Uint8Array(width * height);
    const noiseAt = Math.floor(this.#random() * (1 << 20));
    const [jx, jy] = [0, 0].map(() => Math.round((this.#random() * 2 - 1) * jitter));

    for (let y = 0; y < height; y++) {
      // When this row starts to collect light, and when the screen redrew it.
      const opens = time + (readoutMs * y) / height - (scanoutMs * y) / height;
      const closes = opens + exposureMs;
      const frame = Math.floor(closes / framePeriod);
      const changed = frame * framePeriod + settleMs;
      // Share of the exposure that still saw the previous frame.
      const old = Math.max(0, Math.min(1, (changed - opens) / exposureMs));
      const now = screen(Math.max(0, frame));
      const before = old > 0 ? screen(Math.max(0, frame - 1)) : now;
      const newWeight = Math.round((1 - old) * 256);
      const oldWeight = 256 - newWeight;

      const sourceY = Math.min(height - 1, Math.max(0, y + jy));
      for (let x = 0; x < width; x++) {
        const source = sourceY * width + Math.min(width - 1, Math.max(0, x + jx));
        let a = 0;
        let b = 0;
        for (let i = source * SAMPLES, end = i + SAMPLES; i < end; i++) {
          const module = this.#footprint[i];
          a += now[module];
          b += before[module];
        }
        const light = (a * newWeight + b * oldWeight) / (256 * SAMPLES);
        const value = 28 + light * this.#gain[source] + this.#noise[(noiseAt + y * width + x) & ((1 << 20) - 1)];
        luma[y * width + x] = value < 0 ? 0 : value > 255 ? 255 : value;
      }
    }
    return luma;
  }
}

/** The module pattern of successive sender frames, a few are kept in memory. */
export function screenOf(
  sender: PacketSender,
  schedule: Schedule,
  level: Level,
  layout: Layout,
): (frame: number) => Uint8Array {
  const { columns, rows, side, width, height } = layout;
  const recent = new Map<number, Uint8Array>();
  const pixels = new Uint8ClampedArray(width * height * 4);
  let drawn = -1;
  return (frame) => {
    while (drawn < frame) {
      drawn++;
      // Frames that no shot will look at only move the schedule forward.
      if (drawn < frame - 2) {
        for (let index = 0; index < columns * rows; index++) schedule.next(level.perCode);
        continue;
      }
      sender.beginFrame(width, height);
      for (let index = 0; index < columns * rows; index++) {
        const left = GAP + (index % columns) * (side + GAP);
        const top = GAP + Math.floor(index / columns) * (side + GAP);
        const esi = schedule.next(level.perCode);
        sender.paint(level.version, esi, level.perCode, { columns, rows, index }, width, left, top);
      }
      sender.endFrame(pixels);
      // Two extra entries: the surroundings stay dark, the screen's margin white.
      const modules = new Uint8Array(width * height + 2);
      for (let i = 0; i < width * height; i++) modules[i] = pixels[i * 4] ? 1 : 0;
      modules[width * height + 1] = 1;
      recent.set(drawn, modules);
      recent.delete(drawn - 3);
    }
    const modules = recent.get(frame);
    if (!modules) throw new Error(`Frame ${frame} is gone`);
    return modules;
  };
}
