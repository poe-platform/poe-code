import fontkit from "@pdf-lib/fontkit";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { calcFontData } from "./calc-font-data.js";
import { calcSerifFontData } from "./calc-serif-font-data.js";
import { calcMonoFontData } from "./calc-mono-font-data.js";

/** Match Calc's widest Normal-style digit, rounded to twips, then converted to pixels. */
export function xlsxHtmlDigitWidth(family: string | undefined, size: string | undefined, bold?: string, italic?: string): number {
  const points = Number(size);
  if (!Number.isFinite(points) || points <= 0 || points > 409) return 7;
  const enabled = (value: string | undefined) => value !== undefined && !["0", "false", "off"].includes(value);
  const face = enabled(bold) ? enabled(italic) ? "BoldItalic" : "Bold" : enabled(italic) ? "Italic" : "Regular";
  const name = (family ?? "Arial").toLowerCase();
  const data = ["times new roman", "times", "liberation serif", "serif"].includes(name) ? calcSerifFontData[face]
    : ["courier new", "courier", "liberation mono", "monospace"].includes(name) ? calcMonoFontData[face]
    : calcFontData[family === "DejaVu Sans" ? "Unicode" : face];
  const font = fontkit.create(readZipArchiveEntries(Uint8Array.from(atob(data.zip), char => char.charCodeAt(0))).get("font.ttf")!);
  let width = 0;
  for (const digit of "0123456789") width = Math.max(width,
    Math.round(font.glyphForCodePoint(digit.codePointAt(0)!).advanceWidth * points / font.unitsPerEm * 20) / 20);
  return width * 96 / 72;
}

export interface XlsxHtmlColumns {
  digitWidth?: number | undefined;
  defaultWidth?: number | undefined;
  ranges: { min: number; max: number; width: number }[];
}

/** Emit only the rendered extent, keeping worksheet-wide ranges compact. */
export function* xlsxHtmlColumns(columns: XlsxHtmlColumns, count: number, signal: AbortSignal): Generator<string> {
  const validWidth = (width: number | undefined): width is number => width !== undefined && Number.isFinite(width) && width >= 0 && width <= 255;
  const ranges = columns.ranges.filter(range => Number.isSafeInteger(range.min) && Number.isSafeInteger(range.max)
    && range.min >= 1 && range.max >= range.min && range.max <= 16384 && validWidth(range.width))
    .sort((a, b) => a.min - b.min);
  if (!count) return;
  yield "<colgroup>\n";
  let next = 1;
  function* col(span: number, width: number | undefined): Generator<string> {
    // HTML caps a col element's span at 1000.
    for (let remaining = span; remaining > 0; remaining -= 1000) {
      signal.throwIfAborted();
      // Implicit XLSX columns use eight Normal-style digits plus five pixels of padding.
      const pixels = validWidth(width) ? width * (columns.digitWidth ?? 7) : 8 * (columns.digitWidth ?? 7) + 5;
      yield `<col span="${Math.min(remaining, 1000)}" style="width:${Math.round(pixels)}px">\n`;
    }
  }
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
