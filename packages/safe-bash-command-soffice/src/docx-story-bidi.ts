import {docxLigatureText} from "./docx-ligatures.js";
import {docxBidiText} from "./docx-bidi.js";
import {DocxCellLines} from "./docx-cell-lines.js";
import {docxFontHeight, docxParagraphAscent, docxSingleUnderline, docxSingleStrike} from "./docx-font-height.js";
import {docxLineAdvance} from "./docx-line-spacing.js";
import {docxDisplayUppercase} from "./docx-small-caps.js";
import {sameDocxRunProperties} from "./docx-run-size.js";
import {cosNumber, type PdfContentNode} from "@poe-code/pdf-ast";
import type {DocBlock} from "./html.js";
import type {DocxStoryLine, DocxStoryPart} from "./docx-stories.js";

type Style = Omit<NonNullable<DocBlock["styles"]>[number], "uri" | "image" | "math" | "trackedChange"> & {length: number; uri?: never; image?: never; math?: never};
export type DocxStoryShapedLine = ReturnType<NonNullable<ReturnType<typeof docxBidiText<Style>>>["line"]> & {storyDecorations?: PdfContentNode[]};

/** Plain page-story paragraphs share the body's bounded shaper and line spans. */
export function shapeDocxStory<Image>(parts: readonly DocxStoryPart<Image>[], width: number, height: number, signal = new AbortController().signal, latinLigatures = false): DocxStoryLine<Image>[] | undefined {
  const paragraph = parts[0];
  if (!paragraph || !("alignment" in paragraph) || parts.slice(1).some(part => !("text" in part) || part.text.includes("\t"))) return;
  const western = paragraph.direction !== "rtl" && parts.slice(1).every(part => "text" in part && !part.combine && !part.ruby && [...part.text].every(char => char.codePointAt(0)! < 0x300 || char === "\u200b" || char === "\u2060" || char === "\ufeff"));
  // Only qualified Word text moves off the plain story painter. Fields,
  // linked runs and positioned portions retain their existing story semantics.
  if (western && (!latinLigatures || paragraph.firstLineIndent || paragraph.rightIndent
    || parts.slice(1).some(part => "text" in part && (part.input || part.assignment || part.reference || part.repeatedReference
      || part.custom || part.sequence || part.formula || part.formulaFromCache || part.sequenceValue !== undefined
      || part.mergefield || part.fillin !== undefined || part.conditional || part.storyHref || part.bookmarks
      || part.smallCaps || part.highlight || part.shadow || part.emboss || part.imprint || part.outline
      || part.underline && part.underline !== true && part.underline !== 1 || part.strike && part.strike !== true || part.strikeWords
      || part.rotation || part.position || part.escapementSize || part.baselineRise || part.emphasis || part.border || part.ruby)))) return;
  // Plain stories already have a bounded streaming fallback. Do not turn a
  // previously successful over-limit paragraph into a bidi working-set error.
  if (western && parts.length > 65537) return;
  if (parts.length > 65537) throw new RangeError("Word PDF bidi style working limit exceeded");
  let text = "", offset = 0;
  const styles: Style[] = [];
  for (const part of parts.slice(1)) {
    if (!("text" in part)) continue;
    const value = part.caps ? docxDisplayUppercase(part.text, part.turkishCase) : part.text;
    if (text.length + value.length > 65536) {
      if (western) return;
      throw new RangeError("Word PDF bidi paragraph working limit exceeded");
    }
    const length = new TextEncoder().encode(value).length;
    styles.push({...part, ...(western && part.ligatureKerning !== undefined ? {autoKerning: part.ligatureKerning} : {}), start: offset, end: offset + length, length, bold: !!part.bold, italic: !!part.italic, underline: Number(part.underline ?? 0)});
    text += value; offset += length;
  }
  const bidi = western ? docxLigatureText(text, styles, false, signal)
    : docxBidiText(text, styles, false, signal, paragraph.direction);
  if (!bidi) return;
  const left = paragraph.leftIndent ?? 0;
  width -= left;
  const lines: DocxStoryLine<Image>[] = [], breaker = new DocxCellLines(width);
  let used = 0, breakStart = -1, breakEnd = -1;
  const append = (span: {start: number; end: number}) => {
    signal.throwIfAborted();
    let shaped: DocxStoryShapedLine = bidi.line(span.start, span.end, width);
    const fitWidth = shaped.width;
    // The ordinary story painter retains a wrap separator when it fits.
    // Keep that source space without adding it to the alignment advance.
    if (western && span.end === breakStart) {
      const painted = bidi.line(span.start, breakEnd, width);
      if (painted.width <= width) shaped = {...painted, width: fitWidth};
    }
    let ascent = 0, descent = 0;
    for (const glyph of shaped.glyphs) {
      if (!glyph.unicode.trim()) continue;
      const portion = glyph.rubyMetrics ?? glyph.combineMetrics;
      const above = portion?.ascent ?? docxParagraphAscent(glyph.size, false, false, undefined, glyph.font);
      ascent = Math.max(ascent, above);
      descent = Math.max(descent, portion?.descent ?? docxFontHeight(glyph.size, false, false, undefined, glyph.font) - above);
    }
    if (!shaped.glyphs.length) {ascent = docxParagraphAscent(11); descent = docxFontHeight(11) - ascent;}
    const natural = ascent + descent, advance = docxLineAdvance(natural, paragraph.lineSpacing);
    if (paragraph.lineSpacing?.rule === "exact") ascent = Math.trunc(advance * 20 * 4 / 5) / 20;
    else if (paragraph.lineSpacing?.rule === "atLeast") ascent += advance - natural;
    // Writer's inclusive line interval moves integer-twip glue. Keep the
    // shaped advance intact for fitting and painting, including overwide runs.
    const shift = paragraph.alignment === "right"
      ? Math.max(0, Math.round(width * 20) + 1 - Math.round(shaped.width * 20)) / 20
      : paragraph.alignment === "center" ? western
        ? Math.trunc(Math.max(0, Math.round(width * 20) + 1 - Math.round(shaped.width * 20)) / 2) / 20
        : (width - shaped.width) / 2 : 0;
    for (const glyph of shaped.glyphs) glyph.x += left + shift;
    for (const border of shaped.borders) {border.left += left + shift; border.right += left + shift;}
    if (western) {
      // Decorations belong to the complete story portion, not each substituted
      // glyph. Consume raw advances once; glyph paint keeps its quantization.
      const decorations: PdfContentNode[] = [];
      for (let i = 0; i < shaped.glyphs.length;) {
        const first = shaped.glyphs[i]!, style = first.style;
        if (!style?.underline && !style?.strike) {i++; continue;}
        let end = i + 1, width = first.advance;
        while (end < shaped.glyphs.length) {
          const next = shaped.glyphs[end]!, previous = shaped.glyphs[end - 1]!;
          if (!sameDocxRunProperties(style, next.style) || next.font !== first.font || next.size !== first.size
            || next.index !== previous.index + previous.unicode.length) break;
          width += next.advance; end++;
        }
        const start = first.x + 0.1, right = start + Math.round(width * 20) / 20;
        for (const underline of [true, false]) {
          if (!(underline ? style.underline : style.strike)) continue;
          const metrics = underline ? docxSingleUnderline(first.size, false, false, style.fontFamily, first.font)
            : docxSingleStrike(first.size, false, false, style.fontFamily, first.font);
          const color = (underline ? style.underlineColor : undefined) ?? style.color ?? "000000";
          const y = underline ? -metrics.offset : Math.round(metrics.offset * 20) / 20;
          decorations.push({kind: "graphics-group", ops: [
            {kind: "state-op", operator: "RG", operands: [0, 2, 4].map(i => cosNumber(parseInt(color.slice(i, i + 2), 16) / 255))},
            {kind: "state-op", operator: "w", operands: [cosNumber(underline ? metrics.width : Math.round(metrics.width * 20) / 20)]},
            {kind: "path-op", paint: "S", segments: [{kind: "move", x: start, y}, {kind: "line", x: right, y}]}
          ]});
        }
        for (; i < end; i++) shaped.glyphs[i]!.style = {...shaped.glyphs[i]!.style!, underline: 0, strike: false};
      }
      if (decorations.length) shaped.storyDecorations = decorations;
    }
    used += advance;
    if (used > height) throw new Error("DOCX header/footer does not fit on the page");
    lines.push({height: advance, ascent, direction: paragraph.direction ?? "ltr", runs: [], shaped});
  };
  let byte = 0;
  for (const char of text) {
    signal.throwIfAborted();
    const length = new TextEncoder().encode(char).length;
    if (char === " ") {
      if (breakEnd !== byte) breakStart = byte;
      breakEnd = byte + length;
    }
    const style = bidi.fontAt(byte)?.style, advance = bidi.widthAt(byte);
    if (style?.ruby && advance > width) throw new Error("Unsupported DOCX ruby: wider than the text column");
    for (const span of breaker.add(char === " " && (style?.ruby || style?.combine) ? "\u00a0" : char, length, advance)) append(span);
    byte += length;
  }
  if (!text.endsWith("\n")) append(breaker.finish());
  return lines;
}
