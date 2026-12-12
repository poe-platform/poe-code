import { formatPdfNumber, type ParsedTrueTypeFont } from "@poe-code/pdf-ast";
import { docxEmbeddedFont } from "./docx-pdf-font.js";

/** LibreOffice's default Helvetica watermark, using the bundled compatible face.
 * Page-point rounding follows PDFExport::ImplWriteWatermark; text stays vector. */
export class PdfWatermark {
  readonly font: ParsedTrueTypeFont;
  readonly glyphs = new Map<number, string>();
  private readonly width: number;
  constructor(private readonly text: string, private readonly signal?: AbortSignal) {
    this.font = docxEmbeddedFont("Regular");
    for (const character of text) {
      signal?.throwIfAborted();
      if (!this.font.getGlyphId(character.codePointAt(0)!)) {this.font = docxEmbeddedFont("Unicode"); break;}
    }
    let width = 0;
    for (const character of text) {
      signal?.throwIfAborted();
      const id = this.font.getGlyphId(character.codePointAt(0)!);
      if (!id) throw new Error("Unsupported PDF watermark character");
      this.glyphs.set(id, character);
      width += this.font.measureTextWidth(character, 1);
    }
    this.width = width;
  }
  *content(width: number, height: number): Generator<string> {
    const portrait = width < height;
    const fitted = Math.min(3 * height / 4, Math.max(width, height) / this.width);
    const size = Math.floor(fitted) || fitted;
    const textWidth = Math.round(this.width * size);
    const lineHeight = Math.round((this.font.ascender - this.font.descender) * size / 1000);
    const textHeight = lineHeight + Math.floor(lineHeight / 20);
    const descent = Math.round(-this.font.descender * size / 1000);
    const x = portrait ? Math.floor((width - textHeight) / 2) + descent : Math.floor((width - textWidth) / 2);
    const y = portrait ? height - Math.floor((height - textWidth) / 2) : Math.floor((height - textHeight) / 2) + descent;
    yield `/Artifact << /Type /Pagination /Subtype /Watermark >> BDC\nq\n/WatermarkAlpha gs\n0 1 0 rg\nBT\n/WatermarkFont ${size} Tf\n${portrait ? "0 -1 1 0" : "1 0 0 1"} ${formatPdfNumber(x)} ${formatPdfNumber(y)} Tm\n`;
    let hex = "";
    for (const character of this.text) {
      this.signal?.throwIfAborted();
      hex += this.font.getGlyphId(character.codePointAt(0)!).toString(16).padStart(4, "0");
      if (hex.length >= 4096) {yield `<${hex}> Tj\n`; hex = "";}
    }
    if (hex) yield `<${hex}> Tj\n`;
    yield "ET\nQ\nEMC\n";
  }
}
