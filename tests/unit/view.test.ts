import { describe, expect, it } from 'vitest';
import { Advisor } from '../../src/lib/advice.ts';
import { boundsWithMargin, gridQuad, type Quad } from '../../src/lib/geometry.ts';
import { cellsFor, chooseLayout, gridLayout, LEVELS, Schedule, versionOfPacket } from '../../src/lib/profiles.ts';

describe('the grid', () => {
  it('turns with the screen', () => {
    expect(chooseLayout(LEVELS[2], 6, 16 / 9)).toMatchObject({ columns: 3, rows: 2 });
    expect(chooseLayout(LEVELS[2], 6, 9 / 16)).toMatchObject({ columns: 2, rows: 3 });
    expect(chooseLayout(LEVELS[0], 2, 16 / 9)).toMatchObject({ columns: 2, rows: 1 });
  });

  it('uses fewer codes for tiny files', () => {
    expect(cellsFor(LEVELS[5], 300)).toBe(1);
    expect(cellsFor(LEVELS[2], 300)).toBe(2);
    expect(cellsFor(LEVELS[2], 100_000)).toBe(6);
  });

  it('knows the version from the packet size', () => {
    for (const { version, perCode } of LEVELS) expect(versionOfPacket(16 + perCode * 568)).toBe(version);
  });

  it('is found from any one of its codes', () => {
    const { width, height, side } = gridLayout(24, 3, 2);
    // A tilted view as a projective map of module coordinates.
    const view = (x: number, y: number) => {
      const w = 1 + 0.0004 * x + 0.0002 * y;
      return { x: (200 + 3.6 * x + 0.2 * y) / w, y: (150 - 0.1 * x + 3.5 * y) / w };
    };
    for (let index = 0; index < 6; index++) {
      const left = 4 + (index % 3) * (side + 4);
      const top = 4 + Math.floor(index / 3) * (side + 4);
      const code: Quad = [
        view(left, top),
        view(left + side, top),
        view(left + side, top + side),
        view(left, top + side),
      ];
      const found = gridQuad(code, { columns: 3, rows: 2, index }, 24);
      const expected = [view(0, 0), view(width, 0), view(width, height), view(0, height)];
      found.forEach((point, i) => {
        expect(point.x).toBeCloseTo(expected[i].x, 5);
        expect(point.y).toBeCloseTo(expected[i].y, 5);
      });
    }
  });

  it('crops to even pixels inside the picture', () => {
    const points = [
      { x: 101.5, y: -30 },
      { x: 903.2, y: 640.7 },
    ];
    const box = boundsWithMargin(points, 1279, 719)!;
    expect([box.x % 2, box.y % 2, box.width % 2, box.height % 2]).toEqual([0, 0, 0, 0]);
    expect(box.y).toBe(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1278);
    expect(boundsWithMargin([{ x: NaN, y: 0 }], 100, 100)).toBeNull();
  });
});

describe('the schedule', () => {
  it('shows symbol 0 regularly and never repeats anything else', () => {
    const schedule = new Schedule(1_000_000, () => 0.3);
    const ids = Array.from({ length: 5000 }, () => schedule.next(3));
    expect(ids[0]).toBe(0);
    expect(ids.filter((id) => id === 0)).toHaveLength(125);
    const others = ids.filter((id) => id !== 0);
    expect(new Set(others).size).toBe(others.length);
  });

  it('wraps around before the ids run out', () => {
    const schedule = new Schedule(568 * 100, () => 0.999_999);
    for (let i = 0; i < 2_000_000; i++) {
      const id = schedule.next(5);
      if (id !== 0 && (id < 100 || id + 4 > 0xff_ffff)) throw new Error(`id ${id}`);
    }
  });
});

describe('hints', () => {
  const watch = (cellsAt: (i: number) => number[]) => {
    const advisor = new Advisor(0);
    let time = 0;
    for (let i = 0; i < 150; i++) advisor.add({ time: (time = i * 33), cells: cellsAt(i), gridCells: 6 });
    return advisor.advise(time);
  };
  const all = [0, 1, 2, 3, 4, 5];

  it('match what the camera sees', () => {
    expect(new Advisor(0).advise(100)).toBe('aim');
    expect(watch(() => all)).toBe('faster');
    expect(watch((i) => (i % 2 ? all : []))).toBe('good');
    expect(watch((i) => (i % 8 ? [] : all))).toBe('slower');
    expect(watch(() => [0, 1, 3, 4])).toBe('partial');
    expect(watch((i) => (i < 60 ? all : []))).toBe('aim');
  });
});
