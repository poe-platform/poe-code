import { cosDict, cosNumber, createStandard14FontDict, PdfDocument, resolvePageFonts, type PdfContentNode, type PdfPathSegment, type ResolvedPageFont } from "@poe-code/pdf-ast";
import { docxEmbeddedFont, docxPdfFont } from "./docx-pdf-font.js";
import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import { runKerning } from "./pptx-kerning.js";
import { docxRunWidth } from "./docx-run-size.js";
import { docxShadowOffset } from "./docx-font-height.js";

// Only the fixed standard faces enter this cache, never document glyphs.
const standard = new Map<string, NonNullable<ResolvedPageFont["standardOutlines"]>>();

/** Decorative outlines carry no text operators or structure-tree content. */
export function docxShadowPath(segments: PdfPathSegment[], x: number, y: number, size: number, offset: number, color = "000000", scale = 1): PdfContentNode {
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16));
  // Color::GetLuminance and PDFWriterImpl::drawShadow in LibreOffice.
  const paint = ((red * 77 + green * 151 + blue * 28) >> 8) < 8 ? 192 / 255 : 0;
  return {kind: "marked-content", tag: "Artifact", children: [{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "rg", operands: [paint, paint, paint].map(value => cosNumber(value))},
    {kind: "state-op", operator: "cm", operands: [size * scale, 0, 0, size, x + offset, y - offset].map(value => cosNumber(value))},
    {kind: "path-op", segments, paint: "f"}
  ]}]};
}

/** Yield one glyph at a time so retained painting stays bounded and cancellable. */
export function* docxTextShadow(text: string, x: number, y: number, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily, color?: string, scale = 1, characterSpacing = 0, autoKerning = false, layoutSize = size): Generator<PdfContentNode> {
  let previous = "";
  for (const character of text) {
    if (previous) x += characterSpacing + (autoKerning ? runKerning(previous, character, bold, italic, family) * layoutSize * scale : 0);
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
    x += docxRunWidth(character, layoutSize, bold, italic, family) * scale;
    previous = character;
  }
}
