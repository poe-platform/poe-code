import {docxCursorWidth} from "./docx-pdf-font.js";
import {docxRunWidth, sameDocxRunProperties} from "./docx-run-size.js";
import type {DocxPageSize} from "./docx-page-size.js";
import type {RetainedTextBlocks} from "./retained-blocks.js";

type Run = ReturnType<NonNullable<RetainedTextBlocks["styles"]>> extends AsyncIterable<infer T> ? T : never;
type Style = Pick<Run, "size" | "bold" | "italic" | "fontFamily" | "sourceFontFamily" | "horizontalScale"> | undefined;
export type CharacterGrid = NonNullable<NonNullable<DocxPageSize["lineGrid"]>["character"]>;
export interface GridGlyph {layout: number; paint: number; width: number; portion: number}

/** A portion keeps natural Latin advances; Asian glyphs occupy whole cells.
 * Only counters survive a streamed chunk. Callers retain positions in their
 * existing buffered or paged storage, and complete padding at real boundaries. */
export class DocxCharacterGrid {
  private x = 0;
  private natural = 0;
  private paint = 0;
  private first = 0;
  private last = 0;
  private asian: boolean | undefined;
  private style: Style;
  private size = 12;

  constructor(private readonly grid: CharacterGrid) {}

  append(character: string, offset: number, style: Style, heading: boolean) {
    const cp = character.codePointAt(0)!;
    const asian = cp >= 0x2e80 && cp <= 0xa4cf || cp >= 0xac00 && cp <= 0xd7af || cp >= 0xf900 && cp <= 0xfaff || cp >= 0x20000 && cp <= 0x3ffff;
    const finished = this.asian !== undefined && (asian !== this.asian || asian && !sameDocxRunProperties(style, this.style) || character === "\n" || character === "\r") ? this.finish() : undefined;
    if (this.asian === undefined) {this.first = offset; this.asian = asian; this.style = style; this.size = style?.size ?? (heading ? 18 : 11);}
    const size = style?.size ?? (heading ? 18 : 11), scale = (style?.horizontalScale ?? 100) / 100;
    // ODT retains the authored Western face separately from its Standard 14
    // painter. Grid fitting uses that physical face's advances.
    const family = style?.fontFamily === "Helvetica" && ["arial", "helvetica", "liberation sans"].includes(style.sourceFontFamily?.toLowerCase() ?? "")
      ? "Arial" : style?.fontFamily;
    const width = asian ? Math.ceil(size * scale / this.grid.width) * this.grid.width
      : docxCursorWidth(character, size, style?.bold ?? heading, !!style?.italic, family) * scale;
    const glyph: GridGlyph = {layout: this.x + this.natural, paint: this.x + this.paint, width, portion: this.first};
    this.natural += width;
    // PDFWriter rounds the signed adjustment, then truncates toward zero.
    this.paint += asian ? size - Math.trunc(1000 - width * 1000 / size + 0.5) * size / 1000
      : docxRunWidth(character, size, style?.bold ?? heading, !!style?.italic, family, false, 0, true) * scale;
    this.last = offset;
    return {glyph, finished};
  }

  finish() {
    if (this.asian === undefined) return undefined;
    const natural = Math.round(this.natural * 20), step = Math.round(this.grid.width * 20);
    const width = Math.ceil(natural / step) * step;
    const leading = this.grid.snap ? Math.trunc((this.asian ? Math.ceil(this.size / this.grid.width) * step - this.size * 20 : width - natural) / 2) / 20 : 0;
    const result = {first: this.first, last: this.last, leading, padding: this.asian ? 0 : width / 20 - this.natural};
    this.x += width / 20; this.natural = this.paint = 0; this.asian = undefined;
    return result;
  }
}

/** Wrapped portions restart their glyph array at the new line's grid origin. */
export function docxGridPaint(first: GridGlyph, glyph: GridGlyph, leading: number): number {
  return glyph.portion === first.portion ? glyph.paint - first.paint + leading : glyph.paint - first.layout + leading;
}
