/** Turns what the camera sees into one short hint for the person holding it. */

export type Advice =
  /** No code has been read yet or for a while. */
  | 'aim'
  /** Some codes of the grid are never read. */
  | 'partial'
  /** Codes are found but too few are read. */
  | 'slower'
  /** Nearly everything is read, so there is room for more speed. */
  | 'faster'
  | 'good';

interface Sample {
  time: number;
  /** Cell numbers that were read in this frame. */
  cells: number[];
  gridCells: number;
}

const WINDOW_MS = 3000;
const LOST_MS = 1500;

export class Advisor {
  #samples: Sample[] = [];
  #startedAt: number;
  #lastReadAt = -Infinity;

  constructor(now: number) {
    this.#startedAt = now;
  }

  add(sample: Sample): void {
    this.#samples.push(sample);
    if (sample.cells.length) this.#lastReadAt = sample.time;
    const oldest = sample.time - WINDOW_MS;
    while (this.#samples[0]?.time < oldest) this.#samples.shift();
  }

  /** Share of all codes in view that were read, 0 to 1. */
  yield(): number {
    const grid = this.#gridCells();
    if (!grid || !this.#samples.length) return 0;
    const read = this.#samples.reduce((sum, { cells }) => sum + cells.length, 0);
    return read / (this.#samples.length * grid);
  }

  advise(now: number): Advice {
    if (now - this.#lastReadAt > LOST_MS) return 'aim';
    // Too early to judge.
    if (now - this.#startedAt < WINDOW_MS || this.#samples.length < 15) return 'good';
    const grid = this.#gridCells();
    const counts = new Array<number>(grid).fill(0);
    for (const { cells } of this.#samples) for (const cell of cells) counts[cell]++;
    if (grid > 1 && counts.some((count) => count === 0)) return 'partial';
    const share = this.yield();
    if (share < 0.25) return 'slower';
    if (share > 0.85) return 'faster';
    return 'good';
  }

  #gridCells(): number {
    return this.#samples.findLast(({ gridCells }) => gridCells > 0)?.gridCells ?? 0;
  }
}
