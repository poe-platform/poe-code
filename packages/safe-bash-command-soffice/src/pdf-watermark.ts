import { formatPdfNumber, type ParsedTrueTypeFont } from "@poe-code/pdf-ast";
import { docxRunFont } from "./docx-run-font.js";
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
  private readonly color: string;
  private readonly fontHeight: number | undefined;
  private readonly angle: number | undefined;
  static fromFilter(filter: Record<string, unknown>, signal?: AbortSignal): PdfWatermark | undefined {
    const value = (key: string) => {
      const option = filter[key];
      return option && typeof option === "object" && "value" in option ? option.value : option;
    };
    const plain = value("Watermark"), tiled = value("TiledWatermark");
    const text = typeof plain === "string" && plain ? plain : typeof tiled === "string" ? tiled : "";
    if (!text) return;
    const options = Object.fromEntries(["WatermarkColor", "WatermarkFontName", "WatermarkFontHeight", "WatermarkRotateAngle"].map(key => [key, value(key)]));
    return new PdfWatermark(text, signal, options, !(typeof plain === "string" && plain));
  }
  constructor(private readonly text: string, private readonly signal?: AbortSignal, options: Record<string, unknown> = {}, private readonly tiled = false) {
    const color = options.WatermarkColor === undefined ? 0x00ff00 : Number(options.WatermarkColor);
    if (!Number.isInteger(color) || color < 0 || color > 0xffffff) throw new Error("Invalid PDF WatermarkColor");
    this.color = [(color >>> 16) & 255, (color >>> 8) & 255, color & 255].map(channel => formatPdfNumber(channel / 255)).join(" ");
    this.fontHeight = options.WatermarkFontHeight === undefined ? undefined : Number(options.WatermarkFontHeight);
    this.angle = options.WatermarkRotateAngle === undefined ? undefined : Number(options.WatermarkRotateAngle);
    if (this.fontHeight !== undefined && (!Number.isInteger(this.fontHeight) || this.fontHeight <= 0)) throw new Error("Invalid PDF WatermarkFontHeight");
    if (this.angle !== undefined && (!Number.isInteger(this.angle) || this.angle < -2147483648 || this.angle > 2147483647)) throw new Error("Invalid PDF WatermarkRotateAngle");
    const name = options.WatermarkFontName;
    if (name !== undefined && typeof name !== "string") throw new Error("Invalid PDF WatermarkFontName");
    this.font = docxEmbeddedFont("Regular", tiled ? "Helvetica" : docxRunFont(name));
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
    if (this.tiled) { yield* this.tiles(width, height); return; }
    const portrait = width < height;
    const available = this.angle === undefined ? Math.max(width, height) : width;
    let size = this.fontHeight ?? Math.floor(3 * height / 4);
    while (this.fontHeight === undefined && Math.round(this.width * size) > available) {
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
    const angle = this.angle === undefined ? portrait ? -Math.PI / 2 : 0 : this.angle * Math.PI / 1800;
    const cosine = Math.cos(angle), sine = Math.sin(angle);
    const x = this.angle === undefined ? portrait ? Math.floor((width - textHeight) / 2) + descent : Math.floor((width - textWidth) / 2)
      : width / 2 - cosine * textWidth / 2 + sine * (textHeight / 2 - descent);
    const y = this.angle === undefined ? portrait ? height - Math.floor((height - textWidth) / 2) : Math.floor((height - textHeight) / 2) + descent
      : height / 2 - sine * textWidth / 2 - cosine * (textHeight / 2 - descent);
    yield* this.paint(this.text, size, x, y, angle, this.color);
  }
  private *paint(text: string, size: number, x: number, y: number, angle: number, color: string): Generator<string> {
    const cosine = Math.cos(angle), sine = Math.sin(angle);
    const matrix = [cosine, sine, -sine, cosine, x, y].map(formatPdfNumber).join(" ");
    yield `/Artifact << /Type /Pagination /Subtype /Watermark >> BDC\nq\n/WatermarkAlpha gs\n${color} rg\nBT\n/WatermarkFont ${size} Tf\n${matrix} Tm\n`;
    let chunk = "", advance = 0, position = 0, previous = "", previousWidth = 0;
    for (const character of text) {
      this.signal?.throwIfAborted();
      const kerning = fontPairKerning(this.metrics, previous, character);
      advance += kerning;
      // Rotated text uses whole-point origins. Horizontal text uses PDF1's
      // truncated 1000-unit widths and integer TJ adjustment, cumulatively.
      const nativeWidth = Math.trunc(previousWidth * 1000);
      const adjustment = Math.trunc(nativeWidth - (previousWidth + kerning) * 1000 + 0.5);
      const next = Math.abs(Math.sin(angle)) > 0.000001 ? Math.round(advance * size) : position + (nativeWidth - adjustment) * size / 1000;
      const id = this.font.getGlyphId(character.codePointAt(0)!);
      chunk += `${formatPdfNumber(next - position)} 0 Td <${id.toString(16).padStart(4, "0")}> Tj\n`;
      position = next;
      previousWidth = this.font.getAdvanceWidthUnits(id) / this.font.unitsPerEm;
      advance += previousWidth;
      previous = character;
      if (chunk.length >= 4096) {yield chunk; chunk = "";}
    }
    if (chunk) yield chunk;
    yield "ET\nQ\nEMC\n";
  }
  private *tiles(width: number, height: number): Generator<string> {
    // LibreOffice PDFExport::ImplWriteTiledWatermark: 200pt columns (at most
    // eight), 40pt Liberation Sans, 45 degrees, paired translucent strokes.
    const columns = Math.min(8, Math.floor(width / 200) + 1);
    const tileWidth = width / ((Math.floor(width / 200) + 1) * 1.5);
    const lineHeight = Math.round((this.metrics.ascent - this.metrics.descent) * 40 / this.metrics.unitsPerEm);
    const rows = Math.max(0, Math.floor((height - lineHeight * 4) / (lineHeight * 3)) + 1);
    if (2 * columns * rows * this.text.length > 1_000_000) throw new RangeError("PDF tiled watermark exceeds glyph limit");
    const measure = (text: string) => {
      let width = 0, previous = "";
      for (const character of text) {
        this.signal?.throwIfAborted();
        width += fontPairKerning(this.metrics, previous, character) + this.font.getAdvanceWidthUnits(this.font.getGlyphId(character.codePointAt(0)!)) / this.font.unitsPerEm;
        previous = character;
      }
      return width;
    };
    const firstLine = measure([...this.text].slice(0, 21).join(""));
    const size = Math.max(1, Math.min(40, Math.floor(tileWidth / firstLine)));
    const lines: string[] = [];
    let line = "", lineWidth = 0, previous = "";
    for (const character of this.text) {
      this.signal?.throwIfAborted();
      const advance = fontPairKerning(this.metrics, previous, character) + this.font.getAdvanceWidthUnits(this.font.getGlyphId(character.codePointAt(0)!)) / this.font.unitsPerEm;
      if (line && (lineWidth + advance) * size > tileWidth * 2) { lines.push(line); line = ""; lineWidth = 0; }
      line += character; lineWidth += advance; previous = character;
    }
    if (line) lines.push(line);
    const left = width / 2 - tileWidth * (2 * columns - 1) / 2;
    for (let column = 0; column < columns; column++) for (let row = 0; row < rows; row++) {
      this.signal?.throwIfAborted();
      const centerX = left + column * tileWidth * 2 + tileWidth;
      const centerY = height - (row * 3 + 3) * lineHeight;
      for (const color of ["0.07451 0.078431 0.086275", "0.92549 0.921569 0.913725"]) for (const [index, line] of lines.entries()) {
        const halfWidth = measure(line) * size / 2;
        const offset = (index - (lines.length - 1) / 2) * size;
        yield* this.paint(line, size, centerX - Math.SQRT1_2 * (halfWidth - offset), centerY - Math.SQRT1_2 * (halfWidth + offset), Math.PI / 4, color);
      }
    }
  }

}
