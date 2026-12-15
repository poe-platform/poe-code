import { cosNumber, type PdfContentNode, type PdfPathSegment } from "@poe-code/pdf-ast";
import type { DocxFontFamily } from "./docx-run-font.js";
import { docxSingleUnderline, docxShadowOffset } from "./docx-font-height.js";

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
