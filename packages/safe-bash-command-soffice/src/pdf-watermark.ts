import { formatPdfNumber, type ParsedTrueTypeFont } from "@poe-code/pdf-ast";
import { docxEmbeddedFont } from "./docx-pdf-font.js";
import fontkit, { type Font } from "@pdf-lib/fontkit";
import { fontPairKerning } from "./pptx-kerning.js";

/** LibreOffice's default Helvetica watermark, using the bundled compatible face.
 * Page-point rounding follows PDFExport::ImplWriteWatermark; text stays vector. */
export class PdfWatermark {
  readonly font: ParsedTrueTypeFont;
  readonly glyphs = new Map<number, string>();
  private readonly width: number;
  private readonly metrics: Font;
  constructor(private readonly text: string, private readonly signal?: AbortSignal) {
    this.font = docxEmbeddedFont("Regular");
    for (const character of text) {
      signal?.throwIfAborted();
      if (!this.font.getGlyphId(character.codePointAt(0)!)) {this.font = docxEmbeddedFont("Unicode"); break;}
    }
    this.metrics = fontkit.create(this.font.bytes) as Font;
    let width = 0, previous = "";
    for (const character of text) {
      signal?.throwIfAborted();
      const id = this.font.getGlyphId(character.codePointAt(0)!);
      if (!id) throw new Error("Unsupported PDF watermark character");
      this.glyphs.set(id, character);
      width += fontPairKerning(this.metrics, previous, character) + this.font.getAdvanceWidthUnits(id) / this.font.unitsPerEm;
      previous = character;
    }
    this.width = width;
  }
  *content(width: number, height: number): Generator<string> {
    const portrait = width < height;
    const available = Math.max(width, height);
    let size = Math.floor(3 * height / 4);
    while (Math.round(this.width * size) > available) {
      this.signal?.throwIfAborted();
      size = Math.max(1, Math.min(size - 1, Math.floor(size * available / Math.round(this.width * size))));
      if (size === 1) {size = Math.min(size, available / this.width); break;}
    }
    const textWidth = Math.round(this.width * size);
    // PDF1 rounds ascent and descent separately at 720dpi before MapPoint.
    const scale = size * 10 / this.metrics.unitsPerEm;
    const descentPixels = Math.round(-this.metrics.descent * scale);
    const lineHeight = Math.round((Math.round(this.metrics.ascent * scale) + descentPixels) / 10);
    const textHeight = lineHeight + Math.floor(lineHeight / 20);
    const descent = Math.round(descentPixels / 10);
    const x = portrait ? Math.floor((width - textHeight) / 2) + descent : Math.floor((width - textWidth) / 2);
    const y = portrait ? height - Math.floor((height - textWidth) / 2) : Math.floor((height - textHeight) / 2) + descent;
    yield `/Artifact << /Type /Pagination /Subtype /Watermark >> BDC\nq\n/WatermarkAlpha gs\n0 1 0 rg\nBT\n/WatermarkFont ${size} Tf\n${portrait ? "0 -1 1 0" : "1 0 0 1"} ${formatPdfNumber(x)} ${formatPdfNumber(y)} Tm\n`;
    let chunk = "", advance = 0, position = 0, previous = "";
    for (const character of this.text) {
      this.signal?.throwIfAborted();
      advance += fontPairKerning(this.metrics, previous, character);
      const next = Math.round(advance * size), id = this.font.getGlyphId(character.codePointAt(0)!);
      // Match the reference's whole-point glyph origins, retaining exact
      // advances between them so rounding does not accumulate along the text.
      chunk += `${next - position} 0 Td <${id.toString(16).padStart(4, "0")}> Tj\n`;
      position = next;
      advance += this.font.getAdvanceWidthUnits(id) / this.font.unitsPerEm;
      previous = character;
      if (chunk.length >= 4096) {yield chunk; chunk = "";}
    }
    if (chunk) yield chunk;
    yield "ET\nQ\nEMC\n";
  }
}
