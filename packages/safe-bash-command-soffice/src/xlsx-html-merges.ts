import { parseA1, type Range } from "@poe-code/spreadsheet-engine";

export function xlsxHtmlMerge(reference: string): Range {
  const parts = reference.split(":");
  if (parts.length > 2) throw new Error("Invalid XLSX merge range");
  const size = { rows: 1048576, columns: 16384 };
  const start = parseA1(parts[0]!, size), end = parseA1(parts[1] ?? parts[0]!, size);
  if (start.row > end.row || start.column > end.column) throw new Error("Invalid XLSX merge range");
  return { startRow: start.row, startColumn: start.column, endRow: end.row, endColumn: end.column };
}

/** Sweep rectangles in source-row order; never expand the covered cell area. */
export function xlsxHtmlMergeRows(ranges: readonly Range[], hiddenRows: readonly number[], signal: AbortSignal) {
  const hiddenBefore = (row: number) => {
    let start = 0, end = hiddenRows.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (hiddenRows[middle]! < row) start = middle + 1;
      else end = middle;
    }
    return start;
  };
  const projected = ranges.map(range => {
    signal.throwIfAborted();
    const firstHidden = hiddenBefore(range.startRow);
    const rowspan = range.endRow - range.startRow + 1 - (hiddenBefore(range.endRow + 1) - firstHidden);
    let row = range.startRow;
    for (let i = firstHidden; hiddenRows[i] === row; i++) { signal.throwIfAborted(); row++; }
    return { ...range, row, rowspan };
  }).filter(range => range.rowspan > 0).sort((a, b) => {
    signal.throwIfAborted(); return a.row - b.row || a.startColumn - b.startColumn;
  });
  let next = 0, rows = 0;
  for (const range of projected) rows = Math.max(rows, range.endRow + 1);
  let active: typeof projected = [];
  return {
    rows,
    at(row: number) {
      signal.throwIfAborted();
      active = active.filter(range => { signal.throwIfAborted(); return range.endRow >= row; });
      let added = false;
      while (next < projected.length && projected[next]!.row <= row) {
        signal.throwIfAborted();
        const range = projected[next++]!;
        if (range.endRow >= row) { active.push(range); added = true; }
      }
      if (added) active.sort((a, b) => { signal.throwIfAborted(); return a.startColumn - b.startColumn; });
      return active;
    }
  };
}
