import type { PdfRect } from '../ast.js';

export interface LogicalLine { bbox: PdfRect; baseline: number; fontSize: number }
// Geometry stays on the driver's storage, like type3-word-order. No page-sized
// array is retained by the streaming implementation.
export type LogicalColumn = [left: number, right: number, baseline: number, size: number,
  active: number, region: number, previousBaseline: number, previousSize: number];
export type LogicalOrderRequest =
  | { kind: 'line'; index: number }
  | { kind: 'read'; index: number }
  | { kind: 'write'; index: number; column: LogicalColumn }
  | { kind: 'assign'; index: number; region: number; column: number }
  | { kind: 'region'; index: number; connected: boolean };
export type LogicalOrderReply = LogicalLine | LogicalColumn | undefined;

/** Learn column edges from aligned lines and shared rows, then order only
 * regions containing actual multi-line text. Headings and wide blank bands
 * separate regions. */
export function* logicalTextOrder(count: number): Generator<LogicalOrderRequest, void, LogicalOrderReply> {
  let columns = 0, previousColumn = -1, previousBaseline = Infinity;
  for (let index = 0; index < count; index++) {
    const line = (yield { kind: 'line', index }) as LogicalLine;
    let match = -1, distance = Infinity;
    for (let i = 0; i < columns; i++) {
      const column = (yield { kind: 'read', index: i }) as LogicalColumn;
      const gap = Math.min(Math.abs(line.bbox[0] - column[0]), Math.abs(line.bbox[2] - column[1]));
      if (gap <= line.fontSize * 0.5 && gap < distance) { match = i; distance = gap; }
    }
    const column: LogicalColumn = match < 0 ? [line.bbox[0], line.bbox[2], Infinity, line.fontSize, 0, -1, 0, 0]
      : (yield { kind: 'read', index: match }) as LogicalColumn;
    if (match < 0) match = columns++;
    const gap = column[2] - line.baseline;
    if (gap > 0 && gap <= column[3] * 1.5) column[4] = 1;
    if (previousColumn >= 0 && previousColumn !== match && Math.abs(previousBaseline - line.baseline) <= 4) {
      const previous = (yield { kind: 'read', index: previousColumn }) as LogicalColumn;
      previous[4] = column[4] = 1;
      yield { kind: 'write', index: previousColumn, column: previous };
    }
    column[0] = Math.min(column[0], line.bbox[0]); column[1] = Math.max(column[1], line.bbox[2]);
    column[2] = line.baseline; column[3] = line.fontSize;
    yield { kind: 'write', index: match, column };
    previousColumn = match; previousBaseline = line.baseline;
  }
  let region = 0, connected = false, flowBottom = Infinity;
  for (let index = 0; index < count; index++) {
    const line = (yield { kind: 'line', index }) as LogicalLine;
    let match = -1, left = -Infinity, leftmost = Infinity, rightmost = -Infinity;
    for (let i = 0; i < columns; i++) {
      const column = (yield { kind: 'read', index: i }) as LogicalColumn;
      if (!column[4]) continue;
      leftmost = Math.min(leftmost, column[0]); rightmost = Math.max(rightmost, column[0]);
      if (line.bbox[0] >= column[0] - line.fontSize * 0.5 && line.bbox[0] <= column[1] && column[0] > left) {
        match = i; left = column[0];
      }
    }
    // A full-width heading crosses the last column. Partial-width table
    // headings stay with their own column instead of splitting adjacent prose.
    const spanning = match < 0 || (left === leftmost && left < rightmost && line.bbox[2] > rightmost + line.fontSize * 0.5);
    if (spanning) {
      yield { kind: 'region', index: region++, connected };
      yield { kind: 'assign', index, region, column: 0 };
      yield { kind: 'region', index: region++, connected: false };
      connected = false; flowBottom = Infinity;
    } else {
      // A blank band beyond every preceding line's 2.5 em flow allowance
      // separates stacked column blocks. Ordinary paragraph gaps, or a
      // continuing adjacent column, keep the current region together.
      if (flowBottom !== Infinity && line.bbox[3] < flowBottom) {
        yield { kind: 'region', index: region++, connected };
        connected = false; flowBottom = Infinity;
      }
      flowBottom = Math.min(flowBottom, line.bbox[1] - line.fontSize * 2.5);
      const column = (yield { kind: 'read', index: match }) as LogicalColumn;
      const gap = column[6] - line.baseline;
      if (column[5] === region && gap > 0 && gap <= column[7] * 1.5) connected = true;
      column[5] = region; column[6] = line.baseline; column[7] = line.fontSize;
      yield { kind: 'write', index: match, column };
      yield { kind: 'assign', index, region, column: left };
    }
  }
  yield { kind: 'region', index: region, connected };
}
