import {cosDict, cosNumber, createStandard14FontDict, PdfDocument, resolvePageFonts, type PdfContentNode, type ParsedTrueTypeFont, type PdfPathSegment, type ResolvedPageFont} from "@poe-code/pdf-ast";
import {docxEmbeddedFont, docxPdfFont} from "./docx-pdf-font.js";
import {docxFontName, type DocxFontFamily} from "./docx-run-font.js";
import {docxRunWidth} from "./docx-run-size.js";

const standardFonts = new Map<string, NonNullable<ResolvedPageFont["standardOutlines"]>>();

/** One glyph at a time: relief is paint, never a second accessible text run.
 * Writer's 720dpi PDF device puts relief three pixels right/down for emboss, left/up for engraving. */
export function* docxEmbossPaths(text: string, x: number, y: number, size: number, bold: boolean, italic: boolean, family?: DocxFontFamily, scale = 1, shaped?: {font: ParsedTrueTypeFont; id: number}, offset = 0.3, bodyPaint = false): Generator<PdfPathSegment[]> {
  for (const character of text) {
    const selected = shaped?.font ?? docxPdfFont(character, bold, italic, family);
    let segments: PdfPathSegment[];
    if (shaped) segments = shaped.font.getGlyphOutlineByGid(shaped.id);
    else if (typeof selected !== "string") segments = selected.getGlyphOutline(character.codePointAt(0)!);
    else if (family === "Courier" && selected === "standard") segments = docxEmbeddedFont(bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular", family).getGlyphOutline(character.codePointAt(0)!);
    else {
      const name = docxFontName(family, bold, italic);
      let font = standardFonts.get(name);
      if (!font) {
        font = resolvePageFonts(PdfDocument.create().cos, cosDict({Font: cosDict({Text: createStandard14FontDict(name)})})).get("Text")!.standardOutlines!;
        standardFonts.set(name, font);
      }
      segments = font.getGlyphOutline(character.codePointAt(0)!);
    }
    const left = x + offset, bottom = y - offset;
    if (segments.length) yield segments.map(segment => {
      if (segment.kind === "close") return segment;
      const point = {...segment, x: left + segment.x * size * scale, y: bottom + segment.y * size};
      if (segment.kind === "cubic") return {...point, kind: "cubic", x1: left + segment.x1 * size * scale, y1: bottom + segment.y1 * size, x2: left + segment.x2 * size * scale, y2: bottom + segment.y2 * size};
      if (segment.kind === "rect") return {...point, kind: "rect", width: segment.width * size * scale, height: segment.height * size};
      return point;
    });
    if (shaped) return;
    x += docxRunWidth(character, size, bold, italic, family, false, 0, bodyPaint) * scale;
  }
}

/** Writer drawRelief paints both passes of a single underline. Its relief color
 * follows the text, while its foreground keeps the independently authored RGB. */
export function docxReliefUnderline(left: number, right: number, y: number, width: number, color = "000000", underlineColor = color, offset = 0.3): PdfContentNode {
  const relief = color === "000000" || color.toUpperCase() === "FFFFFF" ? 0 : 192 / 255;
  const foreground = underlineColor === "000000" ? [1, 1, 1] : [0, 2, 4].map(i => parseInt(underlineColor.slice(i, i + 2), 16) / 255);
  return {kind: "marked-content", tag: "Artifact", children: [{kind: "graphics-group", ops: [
    {kind: "state-op", operator: "w", operands: [cosNumber(width)]},
    {kind: "state-op", operator: "RG", operands: [relief, relief, relief].map(value => cosNumber(value))},
    {kind: "path-op", segments: [{kind: "move", x: left + offset, y: y - offset}, {kind: "line", x: right + offset, y: y - offset}], paint: "S"},
    {kind: "state-op", operator: "RG", operands: foreground.map(value => cosNumber(value))},
    {kind: "path-op", segments: [{kind: "move", x: left, y}, {kind: "line", x: right, y}], paint: "S"}
  ]}]};
}
