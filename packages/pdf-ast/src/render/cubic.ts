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

/** Flatten in device coordinates using PDFium's half-pixel flatness test. */
export function flattenCubicPoints(
  x1: number, y1: number, x2: number, y2: number,
  x3: number, y3: number, x4: number, y4: number,
): IterableIterator<readonly [number, number], void, void> {
  // Depth-first traversal retains only the pending right halves (at most 17).
  // Advance synchronously so leaf arithmetic needs no resumable generator frame.
  const pending: number[] = [];
  let pendingLength = 0;
  let ax = x1, ay = y1, bx = x2, by = y2, cx = x3, cy = y3, dx = x4, dy = y4, level = 0;
  let started = false, remaining = true, finished = false;
  return {
    [Symbol.iterator]() { return this; },
    next(): IteratorResult<readonly [number, number], void> {
      if (!started) { started = true; return { done: false, value: [x1, y1] }; }
      while (remaining) {
        let point: readonly [number, number] | undefined;
        const chordX = dx - ax, chordY = dy - ay;
        const d2 = Math.abs((bx - dx) * chordY - (by - dy) * chordX);
        const d3 = Math.abs((cx - dx) * chordY - (cy - dy) * chordX);
        const significant2 = d2 > 1e-30, significant3 = d3 > 1e-30;
        let flat = false;
        if (!significant2 && !significant3) {
          if (Math.abs(ax + cx - 2 * bx) + Math.abs(ay + cy - 2 * by) +
              Math.abs(bx + dx - 2 * cx) + Math.abs(by + dy - 2 * cy) <= 4) {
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
          point = [(bx + cx) / 2, (by + cy) / 2];
        } else if (flat || level < 16) {
          // Accepted non-collinear leaves only need the control midpoint. Compute
          // subdivision coordinates only when splitting or emitting a collinear leaf.
          const abx = (ax + bx) / 2, aby = (ay + by) / 2;
          const bcx = (bx + cx) / 2, bcy = (by + cy) / 2;
          const cdx = (cx + dx) / 2, cdy = (cy + dy) / 2;
          const abcx = (abx + bcx) / 2, abcy = (aby + bcy) / 2;
          const bcdx = (bcx + cdx) / 2, bcdy = (bcy + cdy) / 2;
          const midx = (abcx + bcdx) / 2, midy = (abcy + bcdy) / 2;
          if (flat) point = [midx, midy];
          else {
            // The completed left half ends where its pending right half starts.
            // Retain only the other three points and depth, reusing stack slots.
            pending[pendingLength] = bcdx; pending[pendingLength + 1] = bcdy;
            pending[pendingLength + 2] = cdx; pending[pendingLength + 3] = cdy;
            pending[pendingLength + 4] = dx; pending[pendingLength + 5] = dy;
            pending[pendingLength + 6] = level + 1;
            pendingLength += 7;
            bx = abx; by = aby; cx = abcx; cy = abcy; dx = midx; dy = midy; level++;
            continue;
          }
        }
        if (!pendingLength) remaining = false;
        else {
          pendingLength -= 7;
          ax = dx; ay = dy;
          bx = pending[pendingLength]!; by = pending[pendingLength + 1]!;
          cx = pending[pendingLength + 2]!; cy = pending[pendingLength + 3]!;
          dx = pending[pendingLength + 4]!; dy = pending[pendingLength + 5]!;
          level = pending[pendingLength + 6]!;
        }
        if (point) return { done: false, value: point };
      }
      if (!finished) { finished = true; return { done: false, value: [x4, y4] }; }
      return { done: true, value: undefined };
    }
  };
}

export function flattenCubic(
  x1: number, y1: number, x2: number, y2: number,
  x3: number, y3: number, x4: number, y4: number,
): Array<readonly [number, number]> {
  return Array.from(flattenCubicPoints(x1, y1, x2, y2, x3, y3, x4, y4));
}
