import type { PdfRect } from '../ast.js';
import { textDirection, type PdfTextGeometry } from './text-glyphs.js';

export interface LogicalLine { bbox: PdfRect; baseline: number; fontSize: number; numeric?: boolean; orientation: number; sourceRun?: number | undefined }
export type LogicalOrderRequest =
  | { kind: 'line'; index: number }
  | { kind: 'assign'; index: number; region: number; join: boolean };
export type LogicalOrderReply = LogicalLine | undefined;

export function numericTextPart(text: string): boolean {
  for (const char of text) if (!'0123456789.,%+-− \t'.includes(char)) return false;
  return true;
}

/** Reading-order geometry is local to the text axis; output bounds stay in page space. */
export function logicalLineGeometry(bbox: PdfRect, glyph: PdfTextGeometry): Pick<LogicalLine, 'bbox' | 'baseline' | 'orientation'> {
  const { ux, uy, normal } = textDirection(glyph);
  const orientation = Math.round(Math.atan2(uy, ux) / (Math.PI / 2)) & 3;
  if (orientation === 0) return { bbox, baseline: glyph.baselineY, orientation };
  const along = [], across = [];
  for (const x of [bbox[0], bbox[2]]) for (const y of [bbox[1], bbox[3]]) {
    along.push(x * ux + y * uy); across.push(-x * uy + y * ux);
  }
  return { bbox: [Math.min(...along), Math.min(...across), Math.max(...along), Math.max(...across)], baseline: normal, orientation };
}

/** Partition local whitespace before ordering columns. Geometry stays on the
 * driver's storage; only the pending spatial partitions live in memory. */
export function* logicalTextOrder(count: number, colSpacing?: number, primaryLR = true): Generator<LogicalOrderRequest, void, LogicalOrderReply> {
  let region = 0;
  // Glyph sorting already keeps orientation pools contiguous. Partition each
  // pool independently so another text axis cannot create a false gutter/band.
  const pending: { first: number; end: number; left: number; right: number }[] = [];
  let first = 0, orientation: number | undefined;
  for (let index = 0; index < count; index++) {
    const line = (yield { kind: 'line', index }) as LogicalLine;
    if (orientation !== undefined && line.orientation !== orientation) {
      pending.push({ first, end: index, left: -Infinity, right: Infinity }); first = index;
    }
    orientation = line.orientation;
  }
  pending.push({ first, end: count, left: -Infinity, right: Infinity });
  pending.reverse();
  while (pending.length) {
    const area: (typeof pending)[number] = pending.pop()!;
    let first = -1, entries = 0, numbers = 0, bottom = Infinity, band = -1, bandTop = Infinity, bandFont = 0, bottomFont = 0;
    let left = Infinity, right = -Infinity;
    let compact = colSpacing === undefined, compactRows = 0, compactBaseline = Infinity, previousCell: LogicalLine | undefined;
    for (let index = area.first; index < area.end; index++) {
      const line = (yield { kind: 'line', index }) as LogicalLine;
      if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
      if (first < 0) first = index;
      if (band < 0 && bottom !== Infinity && line.bbox[3] < bottom - bottomFont * 2.5) { band = index; bandTop = bottom; bandFont = bottomFont; }
      if (line.bbox[1] < bottom) {
        bottom = line.bbox[1]; bottomFont = line.fontSize;
      }
      left = Math.min(left, line.bbox[0]); right = Math.max(right, line.bbox[2]);
      entries++; if (line.numeric) numbers++;
      if (previousCell && Math.abs(previousCell.baseline - line.baseline) <= 4) {
        compact &&= line.sourceRun !== undefined && line.sourceRun >= 0 && line.sourceRun === previousCell.sourceRun
          && Math.abs(previousCell.fontSize - line.fontSize) < 0.1
          && line.bbox[0] >= previousCell.bbox[2] && line.bbox[0] - previousCell.bbox[2] <= line.fontSize * 1.5;
        if (Math.abs(compactBaseline - line.baseline) > 4) { compactRows++; compactBaseline = line.baseline; }
      }
      previousCell = line;
    }
    if (!entries) continue;
    // Repeated compact gaps inside continuous source runs identify table rows.
    // A lone spaced line and separately positioned prose columns stay split.
    compact &&= compactRows >= 2;
    // Connected horizontal extents leave a gutter only when no line crosses it.
    let edge = left, gapLeft = left, gapRight = left;
    while (edge < right) {
      let next = right, end = edge;
      for (let index = area.first; index < area.end; index++) {
        const line = (yield { kind: 'line', index }) as LogicalLine;
        if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
        if (line.bbox[0] <= edge) end = Math.max(end, line.bbox[2]);
        else next = Math.min(next, line.bbox[0]);
      }
      if (end > edge) { edge = end; continue; }
      if (next - edge > gapRight - gapLeft) { gapLeft = edge; gapRight = next; }
      if (next <= edge) break;
      edge = next;
    }
    if (band >= 0 && gapRight > gapLeft) {
      // A paragraph break in just one column is not a page-wide section.
      // Paired blocks must both reach the upper edge of the blank band;
      // otherwise preserve the gutter through offset paragraphs/image wraps.
      let leftEnds = false, rightEnds = false;
      for (let index = first; index < band; index++) {
        const line = (yield { kind: 'line', index }) as LogicalLine;
        if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
        if (line.bbox[1] > bandTop + bandFont * 2.5) continue;
        if (line.bbox[0] < gapRight) leftEnds = true;
        else rightEnds = true;
      }
      if (!leftEnds || !rightEnds) band = -1;
    }
    if (band >= 0) {
      pending.push({ ...area, first: band }, { ...area, end: band });
      continue;
    }
    // Preserve rows of numeric results. A table is a relationship between
    // cells on the same baseline, not independent prose flows.
    let table = compact || numbers >= 2 && numbers * 3 >= entries;
    if (table && !compact) {
      let numericTop = -Infinity;
      for (let index = first; index < area.end; index++) {
        const line = (yield { kind: 'line', index }) as LogicalLine;
        if (line.bbox[0] >= area.left && line.bbox[0] < area.right && line.numeric) numericTop = Math.max(numericTop, line.baseline);
      }
      // Data rows can have a label column; two disjoint prose flows beside
      // numeric cells are still columns. Ignore headings above the data.
      let labelLeft = -Infinity, labelRight = Infinity;
      for (let index = first; index < area.end; index++) {
        const line = (yield { kind: 'line', index }) as LogicalLine;
        if (line.bbox[0] < area.left || line.bbox[0] >= area.right || line.numeric || line.baseline > numericTop + 4) continue;
        labelLeft = Math.max(labelLeft, line.bbox[0]);
        labelRight = Math.min(labelRight, line.bbox[2]);
      }
      table = labelLeft <= labelRight;
    }
    let connected = false, rowEnd = first + 1, rowEntries = 1;
    const top = (yield { kind: 'line', index: first }) as LogicalLine;
    let rowNumbers = top.numeric ? 1 : 0;
    let nextRow: LogicalLine | undefined;
    for (let index = first + 1; index < area.end; index++) {
      const line = (yield { kind: 'line', index }) as LogicalLine;
      if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
      if (Math.abs(top.baseline - line.baseline) <= 4) { rowEnd = index + 1; rowEntries++; if (line.numeric) rowNumbers++; }
      else { nextRow = line; break; }
    }
    // A heading can occupy several connected rows. End its block at a
    // paragraph gap or a smaller font before considering the column gutter.
    if (rowEntries === 1 && nextRow && gapRight > gapLeft) {
      let previous = top, headingEnd = rowEnd;
      for (let index = rowEnd; index < area.end; index++) {
        const line = (yield { kind: 'line', index }) as LogicalLine;
        if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
        const distance = previous.baseline - line.baseline;
        if (distance > previous.fontSize * 1.5 || (distance > 4 && previous.fontSize > line.fontSize * 1.5)) {
          // Prose before a larger heading is not itself a multiline heading.
          // Keep its extents available when partitioning the following rows.
          if (line.fontSize > top.fontSize + 0.1) break;
          rowEnd = headingEnd;
          nextRow = line;
          break;
        }
        if (distance <= 4 || Math.abs(top.fontSize - line.fontSize) > 0.1
          || Math.min(previous.bbox[2], line.bbox[2]) <= Math.max(previous.bbox[0], line.bbox[0])) break;
        previous = line;
        headingEnd = index + 1;
      }
    }
    // An isolated heading above columns is read before either column.
    if (nextRow && ((rowEntries === 1 && (top.baseline - nextRow.baseline > top.fontSize * 1.5 || top.fontSize > nextRow.fontSize * 1.5)) || (rowNumbers >= 2 && rowNumbers * 2 > rowEntries))) {
      pending.push({ ...area, first: rowEnd }, { ...area, end: rowEnd });
      continue;
    }
    if (gapRight > gapLeft && !table) {
      for (let index = first; index < area.end && !connected; index++) {
        const line = (yield { kind: 'line', index }) as LogicalLine;
        if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
        for (let j = index + 1; j < area.end; j++) {
          const next = (yield { kind: 'line', index: j }) as LogicalLine;
          if (next.bbox[0] < area.left || next.bbox[0] >= area.right) continue;
          const dy = line.baseline - next.baseline;
          if (dy > line.fontSize * 1.5) break;
          if (dy > 4 && Math.min(line.bbox[2], next.bbox[2]) > Math.max(line.bbox[0], next.bbox[0])) { connected = true; break; }
        }
      }
      // A gutter separates columns only if their vertical ranges overlap.
      // An inset heading above left-aligned body lines is one flow, even
      // when the body alone contains connected horizontal extents.
      let leftTop = -Infinity, leftBottom = Infinity, rightTop = -Infinity, rightBottom = Infinity;
      if (connected) for (let index = first; index < area.end; index++) {
        const line = (yield { kind: 'line', index }) as LogicalLine;
        if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
        if (line.bbox[0] < gapRight) {
          leftTop = Math.max(leftTop, line.baseline); leftBottom = Math.min(leftBottom, line.baseline);
        } else {
          rightTop = Math.max(rightTop, line.baseline); rightBottom = Math.min(rightBottom, line.baseline);
        }
      }
      if (connected && Math.max(leftBottom, rightBottom) <= Math.min(leftTop, rightTop) + 4) {
        const left = { ...area, right: gapRight }, right = { ...area, left: gapRight };
        pending.push(...(primaryLR ? [right, left] : [left, right]));
        continue;
      }
    }
    if (gapRight === gapLeft && nextRow && !table) {
      // A spanning line prevents a gutter. Emit its row, then learn the
      // subsequent columns without allowing this heading to widen them.
      pending.push({ ...area, first: rowEnd }, { ...area, end: rowEnd });
      continue;
    }
    let previous: LogicalLine | undefined;
    let rowBaseline = Infinity, rowRegion = region, remaining = 0, previousRegion = region;
    for (let index = area.first; index < area.end; index++) {
      const line = (yield { kind: 'line', index }) as LogicalLine;
      if (line.bbox[0] < area.left || line.bbox[0] >= area.right) continue;
      // Reserve ranks for this row, then assign them right-to-left. Joined
      // fragments share a rank so their visual glyph order remains intact.
      if (!primaryLR && Math.abs(rowBaseline - line.baseline) > 4) {
        rowBaseline = line.baseline; rowRegion = region; remaining = 0;
        for (let j = index; j < area.end; j++) {
          const next = (yield { kind: 'line', index: j }) as LogicalLine;
          if (next.bbox[0] < area.left || next.bbox[0] >= area.right) continue;
          if (Math.abs(rowBaseline - next.baseline) > 4) break;
          remaining++;
        }
        region += remaining;
      }
      let join = compact && previous !== undefined && Math.abs(previous.baseline - line.baseline) <= 4;
      // A recurring gutter already separates regions. Within a region, a
      // nearby prose line crossing a modest word gap identifies justification.
      // Explicit column spacing remains authoritative.
      if (!table && colSpacing === undefined && previous && Math.abs(previous.baseline - line.baseline) <= 4
        && Math.abs(previous.fontSize - line.fontSize) < 0.1
        && line.bbox[0] >= previous.bbox[2] && line.bbox[0] - previous.bbox[2] <= line.fontSize * 1.5) {
        for (const direction of [-1, 1]) {
          for (let neighbor = index + direction; neighbor >= 0 && neighbor < count; neighbor += direction) {
            const span = (yield { kind: 'line', index: neighbor }) as LogicalLine;
            const distance = Math.abs(span.baseline - line.baseline);
            if (span.orientation !== line.orientation || distance > line.fontSize * 1.9) break;
            if (distance > 4 && !span.numeric && Math.abs(span.fontSize - line.fontSize) < 0.1
              && span.bbox[0] <= previous.bbox[0] + line.fontSize * 0.2 && span.bbox[2] >= line.bbox[2] - line.fontSize * 0.2) {
              join = true; break;
            }
          }
          if (join) break;
        }
      }
      const rank = primaryLR ? region : rowRegion + --remaining;
      previousRegion = join ? previousRegion : rank;
      yield { kind: 'assign', index, region: previousRegion, join };
      previous = line;
    }
    if (primaryLR) region++;
  }
}
