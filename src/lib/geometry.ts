/** Finds the whole grid in a camera frame from the corners of a single code. */

import type { GridPosition } from './codec/codec.ts';
import { GAP, gridLayout } from './profiles.ts';

export interface Point {
  x: number;
  y: number;
}

export type Quad = [Point, Point, Point, Point];

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Maps the unit square (clockwise from the top left) onto a quad. */
function unitSquareTo([p0, p1, p2, p3]: Quad): (u: number, v: number) => Point {
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return {
      x: ((p1.x - p0.x + g * p1.x) * u + (p3.x - p0.x + h * p3.x) * v + p0.x) / w,
      y: ((p1.y - p0.y + g * p1.y) * u + (p3.y - p0.y + h * p3.y) * v + p0.y) / w,
    };
  };
}

/** Corners of the full grid, extrapolated from one decoded code. */
export function gridQuad(code: Quad, grid: GridPosition, version: number): Quad {
  const { side, width, height } = gridLayout(version, grid.columns, grid.rows);
  const left = GAP + (grid.index % grid.columns) * (side + GAP);
  const top = GAP + Math.floor(grid.index / grid.columns) * (side + GAP);
  const map = unitSquareTo(code);
  const at = (x: number, y: number) => map((x - left) / side, (y - top) / side);
  return [at(0, 0), at(width, 0), at(width, height), at(0, height)];
}

/** Box around the points with some room to move, cut to even pixels inside the frame. */
export function boundsWithMargin(points: Point[], frameWidth: number, frameHeight: number, margin = 0.08): Rect | null {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const room = Math.max(maxX - minX, maxY - minY) * margin;
  // Camera frames store colour at half resolution, so crops have to be even.
  const x = Math.max(0, Math.floor((minX - room) / 2) * 2);
  const y = Math.max(0, Math.floor((minY - room) / 2) * 2);
  const right = Math.min(frameWidth & ~1, Math.ceil((maxX + room) / 2) * 2);
  const bottom = Math.min(frameHeight & ~1, Math.ceil((maxY + room) / 2) * 2);
  if (!Number.isFinite(x + y + right + bottom) || right - x < 64 || bottom - y < 64) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function averageSide([a, b, c, d]: Quad): number {
  const length = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y);
  return (length(a, b) + length(b, c) + length(c, d) + length(d, a)) / 4;
}
