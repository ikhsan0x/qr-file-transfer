/** Speed levels and how the codes are laid out on the sender's screen. */

import { HEADER_SIZE, MAX_ESI, SYMBOL_SIZE, symbolCount } from './codec/codec.ts';

export interface Level {
  /** QR version, which sets the number of modules per side. */
  version: number;
  /** RaptorQ symbols per code. */
  perCode: number;
  /** Codes on screen at once. */
  cells: number;
  /** New frames per second. */
  fps: number;
}

/**
 * A camera at 30 fps catches 15 to 20 different frames per second cleanly. Any
 * faster and most shots straddle two frames because of the rolling shutter, so
 * only the level meant for 60 fps cameras goes beyond 20. See docs/MEASUREMENTS.md.
 */
export const LEVELS: readonly Level[] = [
  { version: 24, perCode: 2, cells: 2, fps: 10 },
  { version: 35, perCode: 4, cells: 2, fps: 15 },
  { version: 24, perCode: 2, cells: 6, fps: 20 },
  { version: 30, perCode: 3, cells: 6, fps: 20 },
  { version: 30, perCode: 3, cells: 6, fps: 30 },
  { version: 40, perCode: 5, cells: 6, fps: 20 },
];

export const DEFAULT_LEVEL = 2;

/** Blank modules between codes and around the grid. */
export const GAP = 4;

/** Every this many codes, symbol 0 is sent again because it holds the file name. */
const INFO_INTERVAL = 40;

const VERSION_BY_COUNT: Record<number, number> = { 2: 24, 3: 30, 4: 35, 5: 40 };

export interface Layout {
  columns: number;
  rows: number;
  /** Modules per side of one code. */
  side: number;
  /** Size of the whole grid in modules, margins included. */
  width: number;
  height: number;
}

export function qrSide(version: number): number {
  return version * 4 + 17;
}

export function gridLayout(version: number, columns: number, rows: number): Layout {
  const side = qrSide(version);
  return {
    columns,
    rows,
    side,
    width: columns * (side + GAP) + GAP,
    height: rows * (side + GAP) + GAP,
  };
}

/** Picks the arrangement that gives the largest modules on this screen. */
export function chooseLayout(level: Level, cells: number, aspect: number): Layout {
  let best: Layout | undefined;
  let bestScale = 0;
  for (let columns = 1; columns <= cells; columns++) {
    if (cells % columns) continue;
    const layout = gridLayout(level.version, columns, cells / columns);
    const scale = Math.min(aspect / layout.width, 1 / layout.height);
    if (scale > bestScale) {
      best = layout;
      bestScale = scale;
    }
  }
  return best!;
}

/** A tiny file does not need the full grid, fewer codes can be drawn larger. */
export function cellsFor(level: Level, containerLength: number): number {
  const codes = Math.ceil((symbolCount(containerLength) + 2) / level.perCode);
  if (codes <= 1) return 1;
  if (codes <= 2) return Math.min(2, level.cells);
  if (codes <= 4) return Math.min(4, level.cells);
  return level.cells;
}

export function versionOfPacket(bytes: number): number {
  return VERSION_BY_COUNT[Math.round((bytes - HEADER_SIZE) / SYMBOL_SIZE)] ?? 24;
}

/** Container bytes per second if every code is read. */
export function levelRate(level: Level, cells = level.cells): number {
  return level.perCode * cells * level.fps * SYMBOL_SIZE * (1 - 1 / INFO_INTERVAL);
}

/**
 * Hands out symbol ids. It never waits for anyone: apart from symbol 0, every
 * code carries symbols that were not shown before, so any code the camera
 * misses is replaced by any other one.
 */
export class Schedule {
  readonly #first: number;
  #next: number;
  #count = 0;

  /**
   * Starts at a random repair symbol. After a restart the sender then does not
   * repeat what the receiver already has.
   */
  constructor(containerLength: number, random = Math.random) {
    this.#first = symbolCount(containerLength);
    this.#next = this.#first + Math.floor(random() * ((MAX_ESI + 1) / 2));
  }

  next(perCode: number): number {
    if (this.#count++ % INFO_INTERVAL === 0) return 0;
    if (this.#next + perCode > MAX_ESI) this.#next = this.#first;
    const esi = this.#next;
    this.#next += perCode;
    return esi;
  }
}
