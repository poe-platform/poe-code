import { cosDict, cosNumber, createStandard14FontDict, PdfDocument, resolvePageFonts, type PdfContentNode, type PdfPathSegment, type ResolvedPageFont } from "@poe-code/pdf-ast";
import { docxEmbeddedFont, docxPdfFont } from "./docx-pdf-font.js";
import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import { runKerning } from "./pptx-kerning.js";
import { docxPortionTracking, docxRunWidth } from "./docx-run-size.js";
import { docxSingleUnderline, docxShadowOffset } from "./docx-font-height.js";

// Only the fixed standard faces enter this cache, never document glyphs.
const standard = new Map<string, NonNullable<ResolvedPageFont["standardOutlines"]>>();

/** Decorative outlines carry no text operators or structure-tree content. */
export function docxShadowPath(segments: PdfPathSegment[], x: number, y: number, size: number, offset: number, color = "000000", scale = 1): PdfContentNode {
  const paint = docxShadowColor(color);
  return {kind: "marked-content", tag: "Artifact", children: [{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "rg", operands: [paint, paint, paint].map(value => cosNumber(value))},
    {kind: "state-op", operator: "cm", operands: [size * scale, 0, 0, size, x + offset, y - offset].map(value => cosNumber(value))},
    {kind: "path-op", segments, paint: "f"}
  ]}]};
}

export function docxShadowColor(color: string): number {
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16));
  // Color::GetLuminance and PDFWriterImpl::drawShadow in LibreOffice.
  return ((red * 77 + green * 151 + blue * 28) >> 8) < 8 ? 192 / 255 : 0;
}

/** Single underlines use the glyph shadow's offset and color, not the line RGB. */
export function docxUnderlineShadow(style: {underline?: boolean | number | undefined; shadow?: boolean | undefined; emboss?: boolean | undefined; imprint?: boolean | undefined; bold?: boolean | undefined; italic?: boolean | undefined; fontFamily?: DocxFontFamily | undefined; color?: string | undefined} | undefined, left: number, right: number, baseline: number, size: number, defaultColor = "000000"): PdfContentNode[] {
  if (!style?.shadow || style.emboss || style.imprint || style.underline !== 1 && style.underline !== true) return [];
  const offset = docxShadowOffset(size, !!style.bold, !!style.italic, style.fontFamily);
  const line = docxSingleUnderline(size, !!style.bold, !!style.italic, style.fontFamily);
  const paint = docxShadowColor(style.color ?? defaultColor), y = baseline - line.offset - offset;
  return [{kind: "marked-content", tag: "Artifact", children: [{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "RG", operands: [paint, paint, paint].map(value => cosNumber(value))},
    {kind: "state-op", operator: "w", operands: [cosNumber(line.width)]},
    {kind: "path-op", segments: [{kind: "move", x: left + offset, y}, {kind: "line", x: right + offset, y}], paint: "S"}
  ]}]}];
}

/** Yield one glyph at a time so retained painting stays bounded and cancellable. */
export function* docxTextShadow(text: string, x: number, y: number, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily, color?: string, scale = 1, characterSpacing = 0, autoKerning = false, layoutSize = size, bodyPaint = false, layoutPaint = bodyPaint): Generator<PdfContentNode> {
  let previous = "";
  for (const character of text) {
    if (previous) x += docxPortionTracking(previous, character, characterSpacing) + (autoKerning ? runKerning(previous, character, bold, italic, family) * layoutSize * scale : 0);
    let font = docxPdfFont(character, bold, italic, family);
    if (font === "standard" && family === "Courier") font = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family);
    let segments: PdfPathSegment[];
    if (typeof font === "string") {
      const name = font === "cjk" ? "Times-Roman" : docxFontName(family, bold, italic);
      let outlines = standard.get(name);
      if (!outlines) {
        outlines = resolvePageFonts(PdfDocument.create().cos, cosDict({Font: cosDict({Shadow: createStandard14FontDict(name)})})).get("Shadow")!.standardOutlines!;
        standard.set(name, outlines);
      }
      segments = outlines.getGlyphOutline(character.codePointAt(0)!);
    } else segments = font.getGlyphOutline(character.codePointAt(0)!);
    if (segments.length) yield docxShadowPath(segments, x, y, size, docxShadowOffset(size, bold, italic, family, typeof font === "string" ? undefined : font), color, scale);
    x += (docxRunWidth(character, size, bold, italic, family, false, 0, bodyPaint)
      + docxRunWidth(character, layoutSize - size, bold, italic, family, false, 0, layoutPaint)) * scale;
    previous = character;
  }
}
