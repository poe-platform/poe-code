/*!
 * Anti-Grain Geometry - Version 2.3
 * Copyright (C) 2002-2005 Maxim Shemanarev (http://www.antigrain.com)
 *
 * Permission to copy, use, modify, sell and distribute this software
 * is granted provided this copyright notice appears in all copies.
 * This software is provided "as is" without express or implied
 * warranty, and with no claim as to its suitability for any purpose.
 *
 * Adapted from PDFium third_party/agg23/agg_curves.cpp, curve4_div.
 * See THIRD_PARTY_NOTICES.md for the pinned revision and adaptations.
 */

/** Reuse bounded subdivision scratch across the curves of one path. */
export class CubicPoints implements IterableIterator<readonly [number, number], void, void> {
  x = 0;
  y = 0;
  // At most 16 pending right halves, seven scalar values each.
  private readonly pending: number[] = [];
  private pendingLength = 0;
  private ax = 0; private ay = 0; private bx = 0; private by = 0;
  private cx = 0; private cy = 0; private dx = 0; private dy = 0;
  private x4 = 0; private y4 = 0; private level = 0;
  private started = true; private remaining = false; private finished = true;

  /** Flatten in device coordinates using PDFium's half-pixel flatness test. */
  reset(x1: number, y1: number, x2: number, y2: number,
    x3: number, y3: number, x4: number, y4: number): this {
    this.ax = x1; this.ay = y1; this.bx = x2; this.by = y2;
    this.cx = x3; this.cy = y3; this.dx = this.x4 = x4; this.dy = this.y4 = y4;
    this.pendingLength = this.level = 0;
    this.started = this.finished = false; this.remaining = true;
    return this;
  }
  [Symbol.iterator](): this { return this; }
  return(): IteratorResult<readonly [number, number], void> {
    this.started = this.finished = true; this.remaining = false; this.pendingLength = 0;
    return { done: true, value: undefined };
  }
  next(): IteratorResult<readonly [number, number], void> {
    return this.advance() ? { done: false, value: [this.x, this.y] } : { done: true, value: undefined };
  }
  /** Scalar consumers avoid allocating a point pair and iterator result per vertex. */
  advance(): boolean {
    if (!this.started) { this.started = true; this.x = this.ax; this.y = this.ay; return true; }
    while (this.remaining) {
      let point = false;
      const chordX = this.dx - this.ax, chordY = this.dy - this.ay;
      const d2 = Math.abs((this.bx - this.dx) * chordY - (this.by - this.dy) * chordX);
      const d3 = Math.abs((this.cx - this.dx) * chordY - (this.cy - this.dy) * chordX);
      const significant2 = d2 > 1e-30, significant3 = d3 > 1e-30;
      let flat = false;
      if (!significant2 && !significant3) {
        if (Math.abs(this.ax + this.cx - 2 * this.bx) + Math.abs(this.ay + this.cy - 2 * this.by) +
            Math.abs(this.bx + this.dx - 2 * this.cx) + Math.abs(this.by + this.dy - 2 * this.cy) <= 4) {
          flat = true;
        }
      } else {
        // The upstream one-control-point and two-control-point cases share
        // this distance test; insignificant distances contribute zero.
        const distance = (significant2 ? d2 : 0) + (significant3 ? d3 : 0);
        if (distance * distance <= 0.25 * (chordX * chordX + chordY * chordY)) {
          flat = true;
        }
      }
      if (flat && (significant2 || significant3)) {
        this.x = (this.bx + this.cx) / 2; this.y = (this.by + this.cy) / 2; point = true;
      } else if (flat || this.level < 16) {
        // Accepted non-collinear leaves only need the control midpoint. Compute
        // subdivision coordinates only when splitting or emitting a collinear leaf.
        const abx = (this.ax + this.bx) / 2, aby = (this.ay + this.by) / 2;
        const bcx = (this.bx + this.cx) / 2, bcy = (this.by + this.cy) / 2;
        const cdx = (this.cx + this.dx) / 2, cdy = (this.cy + this.dy) / 2;
        const abcx = (abx + bcx) / 2, abcy = (aby + bcy) / 2;
        const bcdx = (bcx + cdx) / 2, bcdy = (bcy + cdy) / 2;
        const midx = (abcx + bcdx) / 2, midy = (abcy + bcdy) / 2;
        if (flat) { this.x = midx; this.y = midy; point = true; }
        else {
          // The completed left half ends where its pending right half starts.
          // Retain only the other three points and depth, reusing stack slots.
          this.pending[this.pendingLength] = bcdx; this.pending[this.pendingLength + 1] = bcdy;
          this.pending[this.pendingLength + 2] = cdx; this.pending[this.pendingLength + 3] = cdy;
          this.pending[this.pendingLength + 4] = this.dx; this.pending[this.pendingLength + 5] = this.dy;
          this.pending[this.pendingLength + 6] = this.level + 1;
          this.pendingLength += 7;
          this.bx = abx; this.by = aby; this.cx = abcx; this.cy = abcy; this.dx = midx; this.dy = midy; this.level++;
          continue;
        }
      }
      if (!this.pendingLength) this.remaining = false;
      else {
        this.pendingLength -= 7;
        this.ax = this.dx; this.ay = this.dy;
        this.bx = this.pending[this.pendingLength]!; this.by = this.pending[this.pendingLength + 1]!;
        this.cx = this.pending[this.pendingLength + 2]!; this.cy = this.pending[this.pendingLength + 3]!;
        this.dx = this.pending[this.pendingLength + 4]!; this.dy = this.pending[this.pendingLength + 5]!;
        this.level = this.pending[this.pendingLength + 6]!;
      }
      if (point) return true;
    }
    if (!this.finished) { this.finished = true; this.x = this.x4; this.y = this.y4; return true; }
    return false;
  }
}

export function flattenCubic(
  x1: number, y1: number, x2: number, y2: number,
  x3: number, y3: number, x4: number, y4: number,
): Array<readonly [number, number]> {
  return Array.from(new CubicPoints().reset(x1, y1, x2, y2, x3, y3, x4, y4));
}
