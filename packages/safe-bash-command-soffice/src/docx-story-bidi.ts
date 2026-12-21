import {docxBidiText} from "./docx-bidi.js";
import {DocxCellLines} from "./docx-cell-lines.js";
import {docxFontHeight, docxParagraphAscent} from "./docx-font-height.js";
import {docxLineAdvance} from "./docx-line-spacing.js";
import {docxDisplayUppercase} from "./docx-small-caps.js";
import type {DocBlock} from "./html.js";
import type {DocxStoryLine, DocxStoryPart} from "./docx-stories.js";

type Style = Omit<NonNullable<DocBlock["styles"]>[number], "uri" | "image" | "math"> & {length: number; uri?: never; image?: never; math?: never};
export type DocxStoryShapedLine = ReturnType<NonNullable<ReturnType<typeof docxBidiText<Style>>>["line"]>;

/** Plain page-story paragraphs share the body's bounded shaper and line spans. */
export function shapeDocxStory<Image>(parts: readonly DocxStoryPart<Image>[], width: number, height: number, signal = new AbortController().signal): DocxStoryLine<Image>[] | undefined {
  const paragraph = parts[0];
  if (!paragraph || !("alignment" in paragraph) || parts.slice(1).some(part => !("text" in part) || part.text.includes("\t"))) return;
  // Keep ordinary Western stories on their existing font and decoration path.
  if (paragraph.direction !== "rtl" && parts.slice(1).every(part => "text" in part && !part.combine && [...part.text].every(char => char.codePointAt(0)! < 0x300 || char === "\u200b" || char === "\u2060" || char === "\ufeff"))) return;
  if (parts.length > 65537) throw new RangeError("Word PDF bidi style working limit exceeded");
  let text = "", offset = 0;
  const styles: Style[] = [];
  for (const part of parts.slice(1)) {
    if (!("text" in part)) continue;
    const value = part.caps ? docxDisplayUppercase(part.text, part.turkishCase) : part.text;
    if (text.length + value.length > 65536) throw new RangeError("Word PDF bidi paragraph working limit exceeded");
    const length = new TextEncoder().encode(value).length;
    styles.push({...part, start: offset, end: offset + length, length, bold: !!part.bold, italic: !!part.italic, underline: Number(part.underline ?? 0)});
    text += value; offset += length;
  }
  const bidi = docxBidiText(text, styles, false, signal, paragraph.direction);
  if (!bidi) return;
  const left = paragraph.leftIndent ?? 0;
  width -= left;
  const lines: DocxStoryLine<Image>[] = [], breaker = new DocxCellLines(width);
  let used = 0;
  const append = (span: {start: number; end: number}) => {
    signal.throwIfAborted();
    const shaped = bidi.line(span.start, span.end, width);
    let ascent = 0, descent = 0;
    for (const glyph of shaped.glyphs) {
      if (!glyph.unicode.trim()) continue;
      const above = glyph.combineMetrics?.ascent ?? docxParagraphAscent(glyph.size, false, false, undefined, glyph.font);
      ascent = Math.max(ascent, above);
      descent = Math.max(descent, glyph.combineMetrics?.descent ?? docxFontHeight(glyph.size, false, false, undefined, glyph.font) - above);
    }
    if (!shaped.glyphs.length) {ascent = docxParagraphAscent(11); descent = docxFontHeight(11) - ascent;}
    const natural = ascent + descent, advance = docxLineAdvance(natural, paragraph.lineSpacing);
    if (paragraph.lineSpacing?.rule === "exact") ascent = Math.trunc(advance * 20 * 4 / 5) / 20;
    else if (paragraph.lineSpacing?.rule === "atLeast") ascent += advance - natural;
    // Writer's inclusive line interval moves integer-twip glue. Keep the
    // shaped advance intact for fitting and painting, including overwide runs.
    const shift = paragraph.alignment === "right"
      ? Math.max(0, Math.round(width * 20) + 1 - Math.round(shaped.width * 20)) / 20
      : paragraph.alignment === "center" ? (width - shaped.width) / 2 : 0;
    for (const glyph of shaped.glyphs) glyph.x += left + shift;
    for (const border of shaped.borders) {border.left += left + shift; border.right += left + shift;}
    used += advance;
    if (used > height) throw new Error("DOCX header/footer does not fit on the page");
    lines.push({height: advance, ascent, direction: paragraph.direction ?? "ltr", runs: [], shaped});
  };
  let byte = 0;
  for (const char of text) {
    signal.throwIfAborted();
    const length = new TextEncoder().encode(char).length;
    for (const span of breaker.add(char === " " && bidi.fontAt(byte)?.style?.combine ? "\u00a0" : char, length, bidi.widthAt(byte))) append(span);
    byte += length;
  }
  if (!text.endsWith("\n")) append(breaker.finish());
  return lines;
}
