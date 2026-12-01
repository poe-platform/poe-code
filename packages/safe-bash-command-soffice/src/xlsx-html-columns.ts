export interface XlsxHtmlColumns {
  defaultWidth?: number | undefined;
  ranges: { min: number; max: number; width: number }[];
}

/** Emit only the rendered extent, keeping worksheet-wide ranges compact. */
export function* xlsxHtmlColumns(columns: XlsxHtmlColumns, count: number, signal: AbortSignal): Generator<string> {
  const validWidth = (width: number | undefined): width is number => width !== undefined && Number.isFinite(width) && width >= 0 && width <= 255;
  const ranges = columns.ranges.filter(range => Number.isSafeInteger(range.min) && Number.isSafeInteger(range.max)
    && range.min >= 1 && range.max >= range.min && range.max <= 16384 && validWidth(range.width))
    .sort((a, b) => a.min - b.min);
  if (!count || (!ranges.some(range => range.min <= count) && !validWidth(columns.defaultWidth))) return;
  yield "<colgroup>\n";
  let next = 1;
  function* col(span: number, width: number | undefined): Generator<string> {
    // HTML caps a col element's span at 1000.
    for (let remaining = span; remaining > 0; remaining -= 1000) {
      signal.throwIfAborted();
      yield `<col span="${Math.min(remaining, 1000)}"${validWidth(width) ? ` style="width:${Math.floor(width * 7 + 0.5)}px"` : ""}>\n`;
    }
  }
  // XLSX widths use character units; seven pixels is the standard maximum digit width.
  for (const range of ranges) {
    signal.throwIfAborted();
    if (range.min > count) break;
    if (range.min > next) yield* col(range.min - next, columns.defaultWidth);
    const start = Math.max(next, range.min), end = Math.min(count, range.max);
    if (end >= start) yield* col(end - start + 1, range.width);
    next = Math.max(next, end + 1);
  }
  if (next <= count) yield* col(count - next + 1, columns.defaultWidth);
  yield "</colgroup>\n";
}
