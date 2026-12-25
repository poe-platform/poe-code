import {docxHighlightBounds} from "./docx-highlight.js";
import type {ZipSealedArchive} from "@poe-code/office-package";
import {pdfNoteMargin} from "./pdf-note-margins.js";
import {odtPictureShadowBox} from "./odt-picture-shadow.js";
import {odtPictureBorderLines, odtPictureContentBox} from "./odt-picture-borders.js";
import { pdfEncryption } from "./pdf-encryption.js";
import { PdfFileSource, encryptRetainedPdfChunks } from "@poe-code/pdf-ast";
import { renderDocxChart } from "./retained-docx-chart.js";
import {docxPdfPageGeometry} from "./docx-page-size.js";
import { docxPatternUnderline } from "./docx-underline.js";
import {docxBidiBorderPaths, docxBidiTabPaths} from "./docx-bidi-pdf.js";
import { docxShadowColor } from "./docx-shadow.js";
import { docxFontHeight, docxParagraphAscent, docxEmphasisPath, docxShadowOffset } from "./docx-font-height.js";
import { docxCharacterSpacing, sameDocxRunProperties } from "./docx-run-size.js";
import {docxScript} from "./docx-font-height.js";
import { PdfWatermark } from "./pdf-watermark.js";
import { courierPdfFont } from "./courier-pdf-font.js";
import { docxHighlightMetrics, docxDoubleUnderline, docxDoubleStrike, docxSingleStrike, docxFontStrike, docxSingleUnderline, docxSingleOverline, docxDoubleOverline } from "./docx-font-height.js";
import { docxLiteralPdfFont, docxPdfFont, docxFitWidth } from "./docx-pdf-font.js";
import type { DocxShapedBorder, DocxShapedGlyph } from "./docx-bidi.js";
import { ParsedCosDocument, serializeContentAst, embedTrueTypeFontInCos, type ParsedTrueTypeFont, type PdfCosNode, type PdfContentNode } from "@poe-code/pdf-ast";
import { docxFontName, type DocxFontFamily } from "./docx-run-font.js";
import type { RetainedImage } from "./retained-blocks.js";
import { renderSlideShadow } from "./retained-slide-shadow.js";
import { pdfOpeningDestination, pdfPageIndices, pdfPageLayout } from "./pdf-filter.js";
import { pdfaCjkFont, pdfaMetadata, pdfaStandardFont, pdfaPart } from "./pdfa.js";
import { finalizeRetainedPdfa } from "./pdfa-flatten.js";
import { SpanMap } from "./retained-office-xml.js";
import { RetainedPdfTags } from "./retained-pdf-tags.js";
import { docxImageRotationMatrix } from "./docx-image-rotation.js";
import { resolvePath } from "@poe-code/safe-fs/core";
import { measureStandard14TextWidth, createStandard14FontDict, encodeWinAnsiBytes, serializeCosNodeBytes, cosArray, formatPdfNumber, cosDict, cosName, cosNumber, cosRef, cosString, serializeRetainedCosDocumentChunks, type PdfRetainedOutputObject, type PdfSerializedOutputObject } from "@poe-code/pdf-ast";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedSofficeContext } from "./retained-input.js";
import type { retainPdfImage } from "./retained-pdf-image.js";

// PDF form viewers recognize the standard AcroForm font resource names.
const widgetFontNames = {
  "Times-Roman": "TiRo", "Times-Bold": "TiBo", "Times-Italic": "TiIt", "Times-BoldItalic": "TiBI",
  Helvetica: "Helv", "Helvetica-Bold": "HeBo", "Helvetica-Oblique": "HeOb", "Helvetica-BoldOblique": "HeBO",
  Courier: "Cour", "Courier-Bold": "CoBo", "Courier-Oblique": "CoOb", "Courier-BoldOblique": "CoBO"
};

/** Linked bounded byte chunks tolerate metadata allocations in the same backing. */
class ByteChain {
  first = 0;
  last = 0;
  size = 0;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) {}
  async append(bytes: Uint8Array): Promise<void> {
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      this.signal.throwIfAborted();
      const chunk = bytes.subarray(offset, offset + 16384), pointer = this.storage.allocate(16 + chunk.length);
      const header = new Uint8Array(16); new DataView(header.buffer).setFloat64(8, chunk.length);
      await this.storage.write(pointer, header); await this.storage.write(pointer + 16, chunk);
      if (this.last) { const link = new Uint8Array(8); new DataView(link.buffer).setFloat64(0, pointer); await this.storage.write(this.last, link); }
      this.first ||= pointer; this.last = pointer; this.size += chunk.length;
    }
  }
}
async function* readChain(storage: PagedStorage, first: number, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  for (let pointer = first; pointer;) {
    signal.throwIfAborted();
    const header = await storage.read(pointer, 16), view = new DataView(header.buffer, header.byteOffset, 16);
    yield new Uint8Array(await storage.read(pointer + 16, view.getFloat64(8))); pointer = view.getFloat64(0);
  }
}

/** Retain page commands, image resources and serialized objects in caller storage. */
export class RetainedPdf {
  readonly tags: RetainedPdfTags | undefined;
  bitmapOriginOffset = 0;
  private readonly encoder = new TextEncoder();
  private readonly destinations: SpanMap;
  private lastDestination = 0;
  private readonly links: IntegerTable;
  private readonly pageLinks: IntegerTable;
  private linkCount = 0;
  private pageLinkFirst = 0;
  private readonly outlines: IntegerTable;
  private outlineCount = 0;
  private readonly pageSizes: IntegerTable;
  private readonly pages: IntegerTable;
  private readonly forms: IntegerTable;
  private formCount = 0;
  private pageFormFirst = 0;
  private decoratingPage: number | undefined;
  private readonly images: IntegerTable;
  private readonly pageImages: IntegerTable;
  private readonly signal: AbortSignal;
  private page: ByteChain;
  private background: ByteChain | undefined;
  private reliefForeground: ByteChain | undefined;
  exportFormFields = false;
  exportNotes = true;
  private readonly marginRects: IntegerTable;
  private marginCount = 0;
  private pageMarginFirst = 0;
  exportPlaceholders = false;
  private readonly widgets: IntegerTable;
  private readonly pageWidgets: IntegerTable;
  private widgetCount = 0;
  private pageWidgetFirst = 0;
  private lastWidget: {id: number; page: number; start: number; rect: number[]} | undefined;
  private readonly annotations: IntegerTable;
  private annotationCount = 0;
  private pageAnnotationFirst = 0;
  private readonly pageAnnotations: IntegerTable;
  private shadings: ByteChain;
  private readonly pageShadings: IntegerTable;
  private graphicsStates: ByteChain;
  private readonly pageGraphicsStates: IntegerTable;
  private readonly unicodeCharacters: IntegerTable;
  private readonly unicodeMappings: ByteChain;
  private readonly standardFonts = new Set<ReturnType<typeof docxFontName>>();
  private readonly embeddedFonts = new Map<ParsedTrueTypeFont, {name: string; glyphs: Map<number, string>}>();
  private imageCount = 0;
  private pageImageFirst = 0;
  pageCount = 0;
  constructor(private readonly storage: PagedStorage, private readonly context: RetainedSofficeContext, tagged = false) {
    this.signal = context.signal;
    this.tags = tagged ? new RetainedPdfTags(storage, this.signal) : undefined;
    this.destinations = new SpanMap(storage, this.signal);
    this.links = new IntegerTable(storage);
    this.pageLinks = new IntegerTable(storage);
    this.outlines = new IntegerTable(storage);
    this.pageSizes = new IntegerTable(storage);
    this.forms = new IntegerTable(storage);
    this.pages = new IntegerTable(storage); this.images = new IntegerTable(storage); this.pageImages = new IntegerTable(storage);
    this.page = new ByteChain(storage, this.signal);
    this.widgets = new IntegerTable(storage);
    this.pageWidgets = new IntegerTable(storage);
    this.annotations = new IntegerTable(storage);
    this.marginRects = new IntegerTable(storage);
    this.pageAnnotations = new IntegerTable(storage);
    this.shadings = new ByteChain(storage, this.signal);
    this.pageShadings = new IntegerTable(storage);
    this.graphicsStates = new ByteChain(storage, this.signal);
    this.pageGraphicsStates = new IntegerTable(storage);
    this.unicodeCharacters = new IntegerTable(storage);
    this.unicodeMappings = new ByteChain(storage, this.signal);
  }
  async append(value: string | Uint8Array): Promise<void> { await this.page.append(typeof value === "string" ? this.encoder.encode(value) : value); }
  async behindText(draw: () => Promise<void>): Promise<void> {
    const foreground = this.page;
    this.page = this.background ?? new ByteChain(this.storage, this.signal);
    try { await draw(); }
    finally { this.background = this.page; this.page = foreground; }
  }
  async textBackground(x: number, y: number, width: number, height: number, color: boolean | string): Promise<(width: number) => Promise<void>> {
    await this.append(`q\n${typeof color === "string" ? [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16) / 255).join(" ") : "1 1 0"} rg\n${x} ${y} `);
    // A fixed-width numeric slot lets adjoining portions extend this fill below
    // already-painted text without buffering glyphs or changing stream lengths.
    await this.append(String(width).padEnd(32));
    const position = this.page.last + 16;
    await this.append(` ${height} re\nf\nQ\n`);
    return async width => {
      this.signal.throwIfAborted();
      await this.storage.write(position, this.encoder.encode(String(width).padEnd(32)));
    };
  }
  async paragraphBackground(left: number, top: number, right: number, bottom: number, color: string): Promise<(bottom: number) => Promise<void>> {
    await this.append(`q\n${color} rg\n${left} ${top.toFixed(2)} m\n${right} ${top.toFixed(2)} l\n${right} `);
    // As with textBackground, fixed numeric slots extend the original paint
    // below content already retained. Only two coordinates remain live.
    await this.append(bottom.toFixed(2).padEnd(32));
    const rightPosition = this.page.last + 16;
    await this.append(` l\n${left} `);
    await this.append(bottom.toFixed(2).padEnd(32));
    const leftPosition = this.page.last + 16;
    await this.append(" l\nh\nf\nQ\n");
    return async bottom => {
      this.signal.throwIfAborted();
      const bytes = this.encoder.encode(bottom.toFixed(2).padEnd(32));
      await this.storage.write(rightPosition, bytes);
      this.signal.throwIfAborted();
      await this.storage.write(leftPosition, bytes);
    };
  }
  /** Retain foreground commands until the whole relief or shadow portion is behind them. */
  async reliefText(paint: () => Promise<number>, color: string, offset: number, actualText?: string, shadow?: number): Promise<number> {
    const page = this.page, commands = new ByteChain(this.storage, this.signal);
    this.page = commands;
    let width: number;
    try { width = await paint(); } finally { this.page = page; }
    const relief = shadow !== undefined ? `${shadow} ${shadow} ${shadow}` : color === "0 0 0" || color === "1 1 1" ? "0 0 0" : "0.7529411764705882 0.7529411764705882 0.7529411764705882";
    await this.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n1 0 0 1 ${offset} ${-offset} cm\n${relief} rg\nBT\n0 Tr\n`);
    for await (const bytes of readChain(this.storage, commands.first, this.signal)) await this.append(bytes);
    await this.append("ET\nQ\nEMC\nBT\n");
    const foreground = this.reliefForeground ??= new ByteChain(this.storage, this.signal);
    await foreground.append(this.encoder.encode(`ET\nq\n${shadow === undefined && color === "0 0 0" ? "1 1 1" : color} rg\nBT\n`));
    if (actualText !== undefined) {
      await foreground.append(this.encoder.encode("/Span << /ActualText "));
      await foreground.append(serializeCosNodeBytes(cosString(actualText)));
      await foreground.append(this.encoder.encode(" >> BDC\n"));
    }
    for await (const bytes of readChain(this.storage, commands.first, this.signal)) await foreground.append(bytes);
    if (actualText !== undefined) await foreground.append(this.encoder.encode("EMC\n"));
    await foreground.append(this.encoder.encode("ET\nQ\nBT\n"));
    return width;
  }
  async flushReliefText(): Promise<void> {
    if (!this.reliefForeground) return;
    for await (const bytes of readChain(this.storage, this.reliefForeground.first, this.signal)) await this.append(bytes);
    this.reliefForeground = undefined;
  }
  async patternUnderline(kind: number | "overline" | "double-overline", left: number, right: number, baseline: number, size: number, bold = false, italic = false, family?: DocxFontFamily, resolved?: ParsedTrueTypeFont): Promise<void> {
    const {segments, strokeWidth, dashArray, fill} = docxPatternUnderline(kind, left, right, baseline, size, bold, italic, family, resolved);
    await this.append(`q\n${strokeWidth} w\n${dashArray ? `[${dashArray.join(" ")}] 0 d\n0 J\n` : ""}`);
    if (fill) await this.append(`${fill.r} ${fill.g} ${fill.b} rg\n`);
    let started = false;
    for (const segment of segments) {
      if ((segment.kind === "move" || segment.kind === "rect") && started) await this.append(fill ? "B\n" : "S\n");
      started = true;
      await this.append(segment.kind === "cubic" ? `${segment.x1} ${segment.y1} ${segment.x2} ${segment.y2} ${segment.x} ${segment.y} c\n`
        : segment.kind === "rect" ? `${segment.x} ${segment.y} ${segment.width} ${segment.height} re\n`
        : `${segment.x} ${segment.y} ${segment.kind === "move" ? "m" : "l"}\n`);
    }
    await this.append(fill ? "B\nQ\n" : "S\nQ\n");
  }
  async fillOpacity(opacity: number): Promise<void> {
    const name = `Alpha${this.graphicsStates.size}`;
    await this.graphicsStates.append(this.encoder.encode(`/${name} << /ca ${formatPdfNumber(opacity)} >> `));
    await this.append(`/${name} gs\n`);
  }
  async shading(dictionary: AsyncIterable<string>): Promise<void> {
    const name = `Shading${this.shadings.size}`;
    await this.shadings.append(this.encoder.encode(`/${name} `));
    for await (const part of dictionary) {
      this.signal.throwIfAborted();
      await this.shadings.append(this.encoder.encode(part));
    }
    await this.shadings.append(this.encoder.encode("\n"));
    await this.append(`/${name} sh\n`);
  }
  async strokeOpacity(opacity: number): Promise<void> {
    const name = `Alpha${this.graphicsStates.size}`;
    await this.graphicsStates.append(this.encoder.encode(`/${name} << /CA ${formatPdfNumber(opacity)} >> `));
    await this.append(`/${name} gs\n`);
  }
  async lineOpacity(opacity: number, paint: () => Promise<void>): Promise<void> {
    // Paint the shaft and markers opaquely, then composite their silhouette once.
    // Form commands and records share the same bounded storage as page content.
    const page = this.page;
    this.page = new ByteChain(this.storage, this.signal);
    try {
      await paint();
      for (const [offset, value] of [this.page.first, this.page.size, this.pageCount, 1].entries())
        await this.forms.set(BigInt(this.formCount * 4 + offset), BigInt(value));
    } finally { this.page = page; }
    await this.append("q\n");
    await this.fillOpacity(opacity);
    await this.append(`/Form${this.formCount++} Do\nQ\n`);
  }
  async shapedLine(line: {note?: boolean; storyDecorations?: PdfContentNode[]; text: string; glyphs: DocxShapedGlyph[]; borders: DocxShapedBorder[]; tabs?: Parameters<typeof docxBidiTabPaths>[0]}, x: number, y: number, textOriginOffset = 0, bodyBidiOrigin = false, selection?: (uri: {position: number; size: number} | undefined, rect: readonly number[]) => Promise<void>, selectionBounds?: {bottom: number; top: number}): Promise<void> {
    if (this.exportFormFields && line.glyphs.some(glyph => glyph.style?.contentControl)) {
      for (const glyph of line.glyphs) {
        const field = glyph.style?.contentControl;
        if (!field) continue;
        const ascent = docxParagraphAscent(glyph.size, glyph.style?.bold, glyph.style?.italic, glyph.style?.fontFamily, glyph.font);
        const height = docxFontHeight(glyph.size, glyph.style?.bold, glyph.style?.italic, glyph.style?.fontFamily, glyph.font);
        const left = x + glyph.x, bottom = y + glyph.y + (glyph.baselineRise ?? 0);
        await this.formField(field, [left, bottom + ascent - height, left + glyph.advance, bottom + ascent], glyph.size, glyph.style?.bold, glyph.style?.italic, glyph.style?.fontFamily);
      }
      line = {...line, text: "", glyphs: line.glyphs.filter(glyph => !glyph.style?.contentControl)};
    }
    // Keep shaped advances when a widget replaces the prompt or placeholder paint is hidden.
    if (this.exportFormFields) {
      // Shaping has already bounded and positioned these glyphs. Keep one
      // rectangle for each retained field, including combining and RTL text.
      const fields = new Map<number, {field: NonNullable<NonNullable<DocxShapedGlyph["style"]>["placeholderField"]>; rect: number[]; style?: NonNullable<DocxShapedGlyph["style"]> & {size: number} | undefined}>();
      for (const glyph of line.glyphs) {
        const field = glyph.style?.textControl ?? glyph.style?.placeholderField;
        if (!field) continue;
        const ascent = docxParagraphAscent(glyph.size, glyph.style?.bold, glyph.style?.italic, glyph.style?.fontFamily, glyph.font);
        const height = docxFontHeight(glyph.size, glyph.style?.bold, glyph.style?.italic, glyph.style?.fontFamily, glyph.font);
        const left = x + glyph.x, bottom = y + glyph.y + (glyph.baselineRise ?? 0);
        const rect = [left, bottom + ascent - height, left + glyph.advance, bottom + ascent];
        const previous = fields.get(field.value.position);
        if (previous) previous.rect = [Math.min(previous.rect[0]!, rect[0]!), Math.min(previous.rect[1]!, rect[1]!), Math.max(previous.rect[2]!, rect[2]!), Math.max(previous.rect[3]!, rect[3]!)];
        else fields.set(field.value.position, {field, rect, style: glyph.style?.textControl ? {...glyph.style, size: glyph.size} : undefined});
      }
      for (const {field, rect, style} of fields.values()) await this.formField(field, rect, style?.size, style?.bold, style?.italic, style?.fontFamily, style);
    }
    if (this.exportFormFields && line.glyphs.some(glyph => glyph.style?.textControl)) line = {...line, text: "", glyphs: line.glyphs.filter(glyph => !glyph.style?.textControl)};
    if ((this.exportFormFields || !this.exportPlaceholders) && line.glyphs.some(glyph => glyph.style?.placeholder)) line = {...line, text: "", glyphs: line.glyphs.filter(glyph => !glyph.style?.placeholder)};
    // A line form keeps PDFium from guessing vertical page flow from repeated
    // columns of individually positioned glyphs. Coordinates and fonts stay put.
    const page = this.page;
    const taggedLinks = this.tags && line.glyphs.some(glyph => glyph.style?.uri);
    if (taggedLinks) await this.append("ET\nq\n");
    else this.page = new ByteChain(this.storage, this.signal);
    for (const path of docxBidiBorderPaths(line.borders, x, y)) {
      this.signal.throwIfAborted();
      await this.append(serializeContentAst([path]));
      await this.append("\n");
    }
    for (const path of docxBidiTabPaths(line.tabs ?? [], x, y)) {
      this.signal.throwIfAborted();
      await this.append(serializeContentAst([path]));
      await this.append("\n");
    }
    await this.append(`BT\n1 0 0 1 ${x} ${y} Tm\n`);
    let selectionX = x, patternEnd = -1;
    const glyphs = bodyBidiOrigin || line.glyphs.some(glyph => glyph.notePaintOffset !== undefined) ? [...line.glyphs].sort((a, b) => (a.paintIndex ?? a.index) - (b.paintIndex ?? b.index)) : line.glyphs;
    const latinNote = !line.tabs?.length && line.note
      && glyphs.every(glyph => [...glyph.unicode].every(char => char >= " " && char <= "~")
        && !glyph.bidiOriginOffset && !glyph.cluster && !glyph.rotation && !glyph.skew && !glyph.y
        && !glyph.style?.verticalAlign && !glyph.style?.position && !glyph.style?.characterSpacing
        && (glyph.style?.horizontalScale ?? 100) === 100);
    let noteUnderlineEnd = -1, noteUnderlineLeft = 0, noteUnderlineWidth = 0, backgroundEnd = -1;
    let strikeEnd = -1, strikeLeft = 0, strikeWidth = 0;
    for (const [index, glyph] of glyphs.entries()) {
      this.signal.throwIfAborted();
      // Ordinary notes retain the integer hmtx widths used by unshaped text.
      // Shaping still owns glyph positions and layout advances.
      const noteFont = latinNote ? docxPdfFont(glyph.unicode, !!glyph.style?.bold, !!glyph.style?.italic, glyph.style?.fontFamily, true) : undefined;
      const encodedFont = docxLiteralPdfFont(noteFont && typeof noteFont !== "string" ? noteFont : glyph.font, glyph.unicode);
      let resource = this.embeddedFonts.get(encodedFont);
      if (!resource) {resource = {name: `Embedded${this.embeddedFonts.size}`, glyphs: new Map()}; this.embeddedFonts.set(encodedFont, resource);}
      resource.glyphs.set(glyph.id, glyph.unicode);
      const style = glyph.style, size = style?.size ?? glyph.size;
      const rise = glyph.baselineRise ?? style?.baselineRise ?? docxScript(size, style?.verticalAlign, style?.bold, style?.italic, style?.fontFamily, style?.emphasis).baselineRise;
      const left = x + glyph.x, bottom = y + glyph.y + rise, scale = (style?.horizontalScale ?? 100) / 100;
      const paintOffset = glyph.rotation ? 0 : textOriginOffset + (glyph.notePaintOffset ?? (bodyBidiOrigin ? (glyph.bidiOriginOffset ?? 0) + (glyph.bodyPaintOffset ?? 0) : 0));
      if (glyph.rotation || !(style?.emboss || style?.imprint) || !sameDocxRunProperties(glyphs[index - 1]?.style, style)) await this.flushReliefText();
      if (selectionBounds && glyphs[index - 1]?.style?.uri?.position !== style?.uri?.position) selectionX = Math.round(selectionX * 20) / 20;
      // Ordinary single-line body selections use twip cursor extents and the
      // inclusive right endpoint, with PDFWriter's 0.007 pt horizontal expansion.
      // Other selections retain their existing physical glyph coverage.
      if (selection) await selection(style?.uri, selectionBounds ? [
        Math.round(selectionX * 20) / 20 - 0.007, selectionBounds.bottom,
        Math.round((selectionX + glyph.advance) * 20) / 20 + 0.057, selectionBounds.top
      ] : [left + paintOffset,
        bottom + Math.min(glyph.font.bbox[1], glyph.font.descender) * glyph.size / 1000,
        left + paintOffset + (latinNote && style?.noteLabel
          ? encodedFont.getAdvanceWidthUnits(glyph.id) * glyph.size * scale / encodedFont.unitsPerEm
          : Math.max(glyph.advance, glyph.font.getAdvanceWidthUnits(glyph.id) * glyph.size * scale / glyph.font.unitsPerEm)),
        bottom + Math.max(glyph.font.bbox[3], glyph.font.ascender) * glyph.size / 1000]);

      if (taggedLinks && style?.uri) await this.append(await this.tags!.beginLink());
      if (glyph.cluster && glyph.cluster !== glyphs[index - 1]?.cluster) {
        const foreground = style?.emboss || style?.imprint ? this.reliefForeground ??= new ByteChain(this.storage, this.signal) : this.page;
        await foreground.append(this.encoder.encode("/Span << /ActualText "));
        await foreground.append(serializeCosNodeBytes(cosString(glyph.cluster.text)));
        await foreground.append(this.encoder.encode(" >> BDC\n"));
      }
      if (glyph.rotation) await this.append(`ET\nq\n0 ${glyph.rotation} ${-glyph.rotation} 0 ${left + glyph.rotation * bottom} ${bottom - glyph.rotation * left} cm\nBT\n`);
      if (style?.highlight && index > backgroundEnd) {
        const highlight = style.highlight;
        const {ascent, descent} = docxHighlightMetrics(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font);
        let width = glyph.advance;
        backgroundEnd = index;
        if (latinNote) while (backgroundEnd + 1 < glyphs.length) {
          const previous = glyphs[backgroundEnd]!, next = glyphs[backgroundEnd + 1]!;
          if (!sameDocxRunProperties(next.style, style) || next.font !== glyph.font || next.size !== glyph.size
              || next.index !== previous.index + previous.unicode.length) break;
          width += next.advance; backgroundEnd++;
        }
        const bounds = latinNote ? docxHighlightBounds(left, width) : {left, width};
        const band = latinNote ? docxHighlightBounds(-bottom - docxParagraphAscent(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font), docxFontHeight(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font)) : undefined;
        await this.append(`ET\nq\n${typeof highlight === "string" ? [0, 2, 4].map(i => parseInt(highlight.slice(i, i + 2), 16) / 255).join(" ") : "1 1 0"} rg\n${bounds.left} ${band ? -band.left - band.width : bottom - descent} ${bounds.width} ${band?.width ?? ascent + descent} re f\nQ\nBT\n`);
      }
      const color = style?.color ? [0, 2, 4].map(i => parseInt(style.color!.slice(i, i + 2), 16) / 255).join(" ") : "0 0 0";
      const glyphText = `/${resource.name} ${glyph.size} Tf\n${scale} 0 ${glyph.skew * scale} 1 ${left + paintOffset + (glyph.kerningPaintOffset ?? 0)} ${bottom} Tm\n<${glyph.id.toString(16).padStart(4, "0")}> Tj\n`;
      if (style?.shadow && !style.emboss && !style.imprint) {
        const offset = docxShadowOffset(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font);
        const shadow = docxShadowColor(style.color ?? "000000");
        await this.append(`ET\n/Artifact << /ActualText <> >> BDC\nq\n1 0 0 1 ${offset} ${-offset} cm\n${shadow} ${shadow} ${shadow} rg\nBT\n0 Tr\n${glyphText}ET\nQ\nEMC\nBT\n`);
      }
      if (style?.emboss || style?.imprint) {
        await this.reliefText(async () => {
          await this.append(`0 Tr\n${glyphText}`);
          return glyph.advance;
        }, color, style.imprint ? -0.3 : 0.3, glyph.actualText);
      } else {
        if (glyph.actualText !== undefined) {
          await this.append("/Span << /ActualText ");
          await this.append(serializeCosNodeBytes(cosString(glyph.actualText)));
          await this.append(" >> BDC\n");
        }
        await this.append(`${style?.outline ? `2 Tr\n0.25 w\n${color} RG\n1 1 1` : `0 Tr\n${color}`} rg\n${glyphText}`);
        if (glyph.actualText !== undefined) await this.append("EMC\n");
      }
      if (style?.emphasis) {
        const segments = docxEmphasisPath(glyph.unicode, style.emphasis, left + paintOffset, bottom, glyph.size, !!style.bold, !!style.italic, style.fontFamily, scale, glyph);
        if (segments.length) {
          await this.append(`ET\nq\n${color} rg\n`);
          await this.append(serializeContentAst([{kind: "path-op", segments, paint: "f*"}]));
          await this.append("\nQ\nBT\n");
        }
      }
      if (style?.overline && !(style.overlineWords && !glyph.unicode.trim())) {
        const overline = docxSingleOverline(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font, style.overline === "bold");
        const double = style.overline === "double" ? docxDoubleOverline(glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font) : undefined;
        const paint = style.overlineColor ? [0, 2, 4].map(i => parseInt(style.overlineColor!.slice(i, i + 2), 16) / 255).join(" ") : color;
        if (style.overline === "wave" || style.overline === "double-wave") {
          await this.append(`ET\nq\n${paint} RG\n`);
          await this.patternUnderline(style.overline === "double-wave" ? "double-overline" : "overline", left + paintOffset, left + paintOffset + glyph.advance, bottom, glyph.size, !!style.bold, !!style.italic, style.fontFamily, glyph.font);
          await this.append("Q\nBT\n");
        } else for (const offset of double?.offsets ?? [overline.offset]) {
          const lineY = bottom + offset;
          await this.append(`ET\nq\n${paint} RG\n${double?.width ?? overline.width} w\n${style.overline === "dotted" ? `[${overline.width}] 0 d\n` : style.overline === "dot-dot-dash" ? `[${4 * overline.width} ${2 * overline.width} ${overline.width} ${2 * overline.width} ${overline.width} ${2 * overline.width}] 0 d\n` : style.overline === "dot-dash" ? `[${4 * overline.width} ${2 * overline.width} ${overline.width} ${2 * overline.width}] 0 d\n` : style.overline === "dash" || style.overline === "long-dash" ? `[${(style.overline === "long-dash" ? 8 : 4) * overline.width} ${2 * overline.width}] 0 d\n` : ""}${left + paintOffset} ${lineY} m ${left + paintOffset + glyph.advance} ${lineY} l S\nQ\nBT\n`);
        }
      }
      if (style?.underline || style?.strike) {
        const noteUnderline = latinNote && (style.underline === 1 || style.underline === 2)
          && !style.outline && !style.shadow && !style.emboss && !style.imprint && !style.emphasis && !style.border;
        if (noteUnderline && index > noteUnderlineEnd) {
          noteUnderlineEnd = index; noteUnderlineLeft = Math.round((left + paintOffset) * 20) / 20; noteUnderlineWidth = glyph.advance;
          while (noteUnderlineEnd + 1 < glyphs.length) {
            const previous = glyphs[noteUnderlineEnd]!, next = glyphs[noteUnderlineEnd + 1]!;
            if (!sameDocxRunProperties(next.style, style) || next.font !== glyph.font || next.size !== glyph.size
                || next.index !== previous.index + previous.unicode.length) break;
            noteUnderlineWidth += next.advance; noteUnderlineEnd++;
          }
        }
        const scaledStrike = style.strike && scale !== 1 && style.autoKerning && !!textOriginOffset
          && !style.characterSpacing && !glyph.rotation && !style.verticalAlign && !style.smallCaps && !style.emphasis;
        if (scaledStrike && index > strikeEnd) {
          strikeEnd = index; strikeLeft = left + paintOffset; strikeWidth = glyph.advance;
          while (strikeEnd + 1 < glyphs.length) {
            const previous = glyphs[strikeEnd]!, next = glyphs[strikeEnd + 1]!;
            if (style.strikeWords && !next.unicode.trim() || !sameDocxRunProperties(next.style, style)
              || next.index !== previous.index + previous.unicode.length || next.font !== glyph.font || next.size !== glyph.size
              || next.y !== glyph.y || next.baselineRise !== glyph.baselineRise || next.rotation
              || Math.abs(next.x - previous.x - previous.advance) > 0.001) break;
            strikeWidth += next.advance; strikeEnd++;
          }
        }
        const doubleStrike = style.strike === "double" ? docxDoubleStrike(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
        const underline = (style.underline === 1 || style.underline === 3) && style.underlineOffset === undefined ? docxSingleUnderline(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
        const strike = style.fontStrike ? docxFontStrike(glyph.size, false, false, style.fontFamily, glyph.font, style.strike === "bold") : style.strike === true ? docxSingleStrike(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
        await this.append(`ET\nq\n${color} RG\n`);
        if (typeof style.underline === "number" && style.underline >= 4 && index > patternEnd) {
          patternEnd = index;
          let width = glyph.advance;
          // Keep one phase across ordinary spaces; hard blanks own their portion.
          while (style.underline >= 4 && style.underline <= 15 && !glyph.rotation
            && glyph.unicode.length === 1 && glyph.unicode >= " " && glyph.unicode <= "~" && patternEnd + 1 < glyphs.length) {
            const previous = glyphs[patternEnd]!, next = glyphs[patternEnd + 1]!;
            if (next.unicode.length !== 1 || next.unicode < " " || next.unicode > "~" || next.rotation || next.cluster || glyph.cluster
              || !sameDocxRunProperties(style, next.style) || next.font !== glyph.font || next.size !== glyph.size
              || next.y !== glyph.y || next.baselineRise !== glyph.baselineRise
              || next.index !== previous.index + previous.unicode.length
              || Math.abs(next.x - previous.x - previous.advance) > 0.05) break;
            width = next.x - glyph.x + next.advance; patternEnd++;
          }
          if (style.underline === 4) width += Math.min(0, style.characterSpacing ?? 0) / 20;
          const paint = style.underlineColor ? [0, 2, 4].map(i => parseInt(style.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : color;
          await this.append(`${paint} RG\n`);
          await this.patternUnderline(style.underline, left + (style.underline === 4 || bodyBidiOrigin ? paintOffset : 0), left + (style.underline === 4 || bodyBidiOrigin ? paintOffset : 0) + width, bottom, glyph.size, false, false, style.fontFamily, glyph.font);
        }
        const doubleUnderline = style.underline === 2 ? docxDoubleUnderline(glyph.size, false, false, style.fontFamily, glyph.font) : undefined;
        for (const offset of [...(doubleUnderline ? doubleUnderline.offsets : style.underline && style.underline < 4 && !(style.underline === 3 && !glyph.unicode.trim()) ? [underline ? -underline.offset : (style.underlineOffset ?? -0.1) * glyph.size] : []), ...(style.strikeWords && !glyph.unicode.trim() ? [] : doubleStrike?.offsets ?? (style.strike ? [glyph.size * 0.3] : []))]) {
          if (offset < 0 && noteUnderline && index < noteUnderlineEnd || offset > 0 && scaledStrike && index < strikeEnd) continue;
          const paint = offset < 0 && style.underlineColor ? [0, 2, 4].map(i => parseInt(style.underlineColor!.slice(i, i + 2), 16) / 255).join(" ") : color;
          const thickness = offset < 0 && underline ? underline.width : offset < 0 && doubleUnderline ? doubleUnderline.width : offset > 0 && strike ? Math.round(strike.width * 20) / 20 : offset > 0 && doubleStrike ? doubleStrike.width : glyph.size * 0.05;
          const lineY = bottom + (offset > 0 && strike ? Math.round(strike.offset * 20) / 20 : offset);
          if (offset < 0 && noteUnderline) await this.append(`q\n1 0 0 1 ${noteUnderlineLeft} ${bottom} cm\n${paint} RG\n${thickness} w\n0 ${offset} m ${Math.trunc(Math.round(noteUnderlineWidth * 120) / 12) / 10} ${offset} l S\nQ\n`);
          else if (offset > 0 && scaledStrike) await this.append(`${paint} RG\n${thickness} w\n${strikeLeft} ${lineY} m ${strikeLeft + Math.trunc(strikeWidth * 10 + 1e-9) / 10} ${lineY} l S\n`);
          else await this.append(`${paint} RG\n${thickness} w\n${left} ${lineY} m ${left + glyph.advance} ${lineY} l S\n`);
        }
        await this.append("Q\nBT\n");
      }
      if (glyph.rotation) {
        await this.flushReliefText();
        await this.append("ET\nQ\nBT\n");
      }
      if (!selection && style?.uri) {
        await this.link(style.uri, [left, bottom - glyph.size * 0.25, left + glyph.advance, bottom + glyph.size], this.tags?.link);
        if (taggedLinks) await this.append(await this.tags!.endLink());
      }
      selectionX += glyph.advance;
      if (glyph.cluster && glyph.cluster !== glyphs[index + 1]?.cluster)
        await (this.reliefForeground ?? this.page).append(this.encoder.encode("EMC\n"));
    }
    await this.flushReliefText();
    // A control-only line still needs a text-showing operation for ActualText.
    if (!line.glyphs.length && line.text) {
      await this.append("/Span << /ActualText ");
      await this.append(serializeCosNodeBytes(cosString(line.text)));
      await this.append(" >> BDC\n3 Tr\n/Body 11 Tf\n( ) Tj\n0 Tr\nEMC\n");
    }
    await this.append("ET\n");
    if (line.storyDecorations) {
      await this.append(`q\n1 0 0 1 ${x} ${y} cm\n`);
      await this.append(serializeContentAst(line.storyDecorations));
      await this.append("\nQ\n");
    }
    if (taggedLinks) { await this.append("Q\nBT\n"); return; }
    for (const [offset, value] of [this.page.first, this.page.size, this.decoratingPage ?? this.pageCount, 0].entries())
      await this.forms.set(BigInt(this.formCount * 4 + offset), BigInt(value));
    this.page = page;
    await this.append(`ET\n/Form${this.formCount++} Do\nBT\n`);
  }
  async text(value: string | AsyncIterable<string>, heading: boolean, size: number, italic = false, family?: DocxFontFamily | ParsedTrueTypeFont, characterSpacing = 0, layoutSize?: number, bodyPaint = false, paintSize = size): Promise<number> {
    // Device-rounded glyph height must not change advances or script layout.
    const spacing = docxCharacterSpacing(characterSpacing, size);
    if (spacing) await this.append(`${spacing} Tc\n`);
    // Preserve standard faces; embed supported Unicode and validate CJK coverage.
    const name = docxFontName(typeof family === "object" ? undefined : family, heading, italic);
    const font = family && family !== "Helvetica" ? name : italic ? heading ? "BoldItalic" : "Italic" : heading ? "Heading" : "Body";
    if (family && family !== "Helvetica") this.standardFonts.add(name);
    await this.append(`/${font} ${paintSize} Tf\n`);
    let run = "", selected: ReturnType<typeof docxPdfFont> = "standard", width = 0, open = false;
    const streaming = typeof value !== "string";
    const flush = async (finish = true) => {
      if (open && finish && !run) { await this.append(`> Tj\n/${font} ${paintSize} Tf\n`); open = false; }
      if (!run) return;
      let bytes: Uint8Array, resourceName = font;
      if (typeof selected !== "string") {
        let resource = this.embeddedFonts.get(selected);
        if (!resource) {
          resource = {name: `Embedded${this.embeddedFonts.size}`, glyphs: new Map()};
          this.embeddedFonts.set(selected, resource);
        }
        const encoded = selected.encodeTextToCidHex(run);
        for (const [glyph, character] of encoded.usedGlyphs) resource.glyphs.set(glyph, character);
        resourceName = resource.name;
        bytes = encoded.hexBytes;
      } else if (selected === "cjk") {
        bytes = new Uint8Array(run.length * 2);
        const view = new DataView(bytes.buffer);
        for (let index = 0; index < run.length; index++) view.setUint16(index * 2, run.charCodeAt(index));
        resourceName = "Unicode";
      } else bytes = encodeWinAnsiBytes(run);
      if (streaming) {
        if (!open) await this.append(`/${resourceName} ${paintSize} Tf\n<`);
        let hex = "";
        for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
        await this.append(hex);
        open = !finish;
        if (finish) await this.append(`> Tj\n/${font} ${paintSize} Tf\n`);
      } else {
        if (resourceName !== font) await this.append(`/${resourceName} ${paintSize} Tf\n`);
        await this.append(serializeCosNodeBytes(cosString(bytes)));
        await this.append(" Tj\n");
        if (resourceName !== font) await this.append(`/${font} ${paintSize} Tf\n`);
      }
      run = "";
    };
    for await (const chunk of typeof value === "string" ? [value] : value) {
      for (const character of chunk) {
        this.signal.throwIfAborted();
        const physical = typeof family === "object" ? family : docxPdfFont(character, heading, italic, family, bodyPaint);
        const next = typeof physical === "string" ? physical : docxLiteralPdfFont(physical, character);
        if (next !== selected) await flush();
        if (next === "cjk") {
          const code = BigInt(character.codePointAt(0)!);
          if (!await this.unicodeCharacters.get(code)) {
            await this.unicodeCharacters.set(code, 1n);
            let hex = "";
            for (let index = 0; index < character.length; index++) hex += character.charCodeAt(index).toString(16).padStart(4, "0");
            await this.unicodeMappings.append(this.encoder.encode(`1 beginbfchar\n<${hex}> <${hex}>\nendbfchar\n`));
          }
        }
        const advance = next === "cjk" ? size : next === "standard" ? measureStandard14TextWidth(character, name, size) : next.measureTextWidth(character, size);
        const layoutAdvance = layoutSize === undefined ? advance : docxFitWidth(character, layoutSize, heading, italic, typeof family === "object" ? undefined : family);
        width += layoutAdvance;
        width += spacing;
        selected = next; run += character;
        if (layoutSize !== undefined || paintSize !== size) {
          await flush();
          await this.append(`[${formatPdfNumber((advance * (paintSize / size) - layoutAdvance) * 1000 / paintSize)}] TJ\n`);
        }
      }
      if (streaming) await flush(false);
    }
    await flush();
    // The caller expresses subsequent tracking and kerning in its original size.
    if (paintSize !== size) await this.append(`/${font} ${size} Tf\n`);
    if (spacing) await this.append("0 Tc\n");
    return width;
  }
  async formField(field: {value: {position: number; size: number}; description?: {position: number; size: number} | undefined; choices?: {position: number; size: number} | undefined; dateFormat?: {position: number; size: number} | undefined; selectionOnly?: boolean | undefined; checked?: boolean | undefined}, bounds: number[], size = 8, bold = false, italic = false, family?: DocxFontFamily, control?: {color?: string | undefined}): Promise<void> {
    this.signal.throwIfAborted();
    const checkbox = field.checked !== undefined;
    // Writer centers a font-sized box on the content-control line. Its border
    // stays on the page while the annotation owns the switchable checkmark.
    if (checkbox) {
      const side = size + 1 / 20, bottom = (bounds[1]! + bounds[3]! - side) / 2;
      bounds = [bounds[0]! + size / 60, bottom, bounds[0]! + size / 60 + side, bottom + side];
    }
    let rect = bounds;
    // A layout run can arrive in several word/space portions. Extend the
    // existing field on this line without allocating one widget per word.
    const previous = this.lastWidget;
    const start = control && previous?.id === field.value.position ? previous.start : bounds[0]!;
    if (control && previous?.id === field.value.position && (checkbox || previous.page !== this.pageCount)) return;
    if (previous?.id === field.value.position && previous.page === this.pageCount && (control || previous.rect[1] === bounds[1] && previous.rect[3] === bounds[3])) {
      // Writer uses the first start and final end, even across line breaks.
      // The resulting multiline rectangle need not contain every painted glyph.
      rect = control ? [Math.min(start, bounds[2]! - 1 / 20), Math.min(previous.rect[1]!, bounds[1]!), Math.max(start + 1 / 20, bounds[2]!), Math.max(previous.rect[3]!, bounds[3]!)]
        : [Math.min(previous.rect[0]!, bounds[0]!), bounds[1]!, Math.max(previous.rect[2]!, bounds[2]!), bounds[3]!];
    } else {
      const body = new ByteChain(this.storage, this.signal);
      const font = control || field.choices || field.dateFormat ? docxFontName(family, bold, italic) : undefined;
      if (font) this.standardFonts.add(font);
      const color = control?.color;
      const paint = color ? [0, 2, 4].map(i => formatPdfNumber(parseInt(color.slice(i, i + 2), 16) / 255)).join(" ") : "0 0 0";
      await body.append(this.encoder.encode(` /FT ${checkbox ? "/Btn" : field.choices ? `/Ch /Ff ${field.selectionOnly ? 131072 : 393216}` : control ? "/Tx /Ff 4096" : "/Tx"} /DA (${paint} rg /${font ? control || field.dateFormat ? widgetFontNames[font] : font : "Body"} ${formatPdfNumber(size)} Tf)`));
      const string = async (span: {position: number; size: number}, prefix = "") => {
        await body.append(this.encoder.encode(`${prefix}<FEFF`));
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for (let offset = 0; offset < span.size; offset += 2048) {
          this.signal.throwIfAborted();
          const value = decoder.decode(await this.storage.read(span.position + offset, Math.min(2048, span.size - offset)), {stream: offset + 2048 < span.size});
          let hex = "";
          for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4, "0");
          await body.append(this.encoder.encode(hex));
        }
        await body.append(this.encoder.encode(">"));
      };
      for (const [key, span] of [["V", field.value], ["DV", field.value], ["TU", field.description]] as const) {
        if (span && (!checkbox || key === "TU")) await string(span, ` /${key} `);
      }
      if (checkbox) await body.append(this.encoder.encode(` /V /${field.checked ? "Yes" : "Off"} /DV /${field.checked ? "Yes" : "Off"} /AS /${field.checked ? "Yes" : "Off"}`));
      if (field.choices) {
        await body.append(this.encoder.encode(" /Opt ["));
        if (field.selectionOnly && field.value.size) {
          // Writer prepends a missing current label, preserving the authored order.
          let matched = false;
          for (let offset = 0; offset < field.choices.size && !matched; offset += 16) {
            this.signal.throwIfAborted();
            const bytes = await this.storage.read(field.choices.position + offset, 16);
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            matched = view.getFloat64(8) === field.value.size;
            for (let position = 0; matched && position < field.value.size; position += 2048) {
              this.signal.throwIfAborted();
              const size = Math.min(2048, field.value.size - position);
              const label = await this.storage.read(view.getFloat64(0) + position, size);
              const value = await this.storage.read(field.value.position + position, size);
              matched = label.every((byte, index) => byte === value[index]);
            }
          }
          if (!matched) await string(field.value);
        }
        for (let offset = 0; offset < field.choices.size; offset += 16) {
          this.signal.throwIfAborted();
          const bytes = await this.storage.read(field.choices.position + offset, 16);
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          await string({position: view.getFloat64(0), size: view.getFloat64(8)});
        }
        await body.append(this.encoder.encode("]"));
      }
      if (field.dateFormat) {
        await body.append(this.encoder.encode(" /AA <<"));
        for (const [key, action] of [["F", "AFDate_FormatEx"], ["K", "AFDate_KeystrokeEx"]]) {
          await body.append(this.encoder.encode(` /${key} << /S /JavaScript /JS <FEFF`));
          const append = async (text: string) => {
            let hex = "";
            for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
            await body.append(this.encoder.encode(hex));
          };
          await append(`${action}("`);
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true}), span = field.dateFormat;
          for (let offset = 0; offset < span.size; offset += 1024) {
            this.signal.throwIfAborted();
            const text = decoder.decode(await this.storage.read(span.position + offset, Math.min(1024, span.size - offset)), {stream: offset + 1024 < span.size});
            let lower = "";
            // Writer lowercases ASCII format tokens, preserving quoted Unicode text.
            for (const character of text) {
              const code = character.charCodeAt(0);
              lower += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : character;
            }
            await append(JSON.stringify(lower).slice(1, -1));
          }
          await append('");');
          await body.append(this.encoder.encode("> >>"));
        }
        await body.append(this.encoder.encode(" >>"));
      }
      await this.widgets.set(BigInt(this.widgetCount * 7), BigInt(body.first));
      await this.widgets.set(BigInt(this.widgetCount * 7 + 1), BigInt(body.size));
      await this.widgets.set(BigInt(this.widgetCount * 7 + 6), checkbox ? 3n : control ? 2n : field.choices || field.dateFormat ? 1n : 0n);
      this.widgetCount++;
    }
    for (const [i, value] of rect.entries()) await this.widgets.set(BigInt((this.widgetCount - 1) * 7 + 2 + i), BigInt(Math.round(value * 1_000_000)));
    this.lastWidget = {id: field.value.position, page: this.pageCount, start, rect};
  }
  async noteMargin(rect: readonly number[]): Promise<void> {
    for (const [field, value] of rect.entries()) await this.marginRects.set(BigInt(this.marginCount * 4 + field), BigInt(Math.round(value * 1_000_000)));
    this.marginCount++;
  }
  async comment(comment: import("./retained-docx-comments.js").RetainedComment, rect: readonly number[]): Promise<void> {
    if (!this.exportNotes) return;
    const annotation = new ByteChain(this.storage, this.signal);
    await annotation.append(this.encoder.encode(" /Name /Comment"));
    for (const [key, span] of [["Contents", comment.contents], ["T", comment.author], ["M", comment.date]] as const) {
      if (!span.size && key === "M") continue;
      await annotation.append(this.encoder.encode(` /${key} <FEFF`));
      const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
      const append = async (value: string) => {
        let hex = "";
        for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4, "0");
        await annotation.append(this.encoder.encode(hex));
      };
      for (let offset = 0; offset < span.size; offset += 4096) {
        this.signal.throwIfAborted();
        await append(decoder.decode(await this.storage.read(span.position + offset, Math.min(4096, span.size - offset)), {stream: true}));
      }
      await append(decoder.decode());
      await annotation.append(this.encoder.encode(">"));
    }
    await annotation.append(this.encoder.encode(" >>\n"));
    const values = [annotation.first, annotation.size, ...rect.map(value => Math.round(value * 1_000_000))];
    for (const [field, value] of values.entries()) await this.annotations.set(BigInt(this.annotationCount * 6 + field), BigInt(value));
    this.annotationCount++;
  }
  async link(uri: {position: number; size: number; anchor?: {position: number; size: number; atEnd?: boolean}}, rect: readonly number[], tag = 0): Promise<void> {
    // Paired automatic note links record their own destination at the final
    // painted selection, including shaping, pagination and frame transforms.
    if (uri.anchor) await this.bookmark(uri.anchor, rect[uri.anchor.atEnd ? 2 : 0]!, rect[3]!);
    const values = [uri.position, uri.size, ...rect.map(value => Math.round(value * 1_000_000)), tag];
    for (const [field, value] of values.entries()) await this.links.set(BigInt(this.linkCount * 7 + field), BigInt(value));
    if (tag) await this.tags!.annotate(tag, this.linkCount - this.pageLinkFirst);
    this.linkCount++;
  }
  async bookmark(name: {position: number; size: number}, x: number, y: number): Promise<void> {
    if (await this.destinations.get(name)) return;
    const bytes = new Uint8Array(48), view = new DataView(bytes.buffer);
    view.setFloat64(0, this.pageCount); view.setFloat64(8, x); view.setFloat64(16, y);
    view.setFloat64(24, name.position); view.setFloat64(32, name.size); view.setFloat64(40, this.lastDestination);
    this.lastDestination = await this.storage.append(bytes);
    await this.destinations.set(name, {position: this.lastDestination, size: bytes.length});
  }
  async outline(level: number, title: AsyncIterable<Uint8Array>, y: number): Promise<void> {
    const bytes = new ByteChain(this.storage, this.signal), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const append = async (text: string) => {
      let hex = "";
      for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
      await bytes.append(this.encoder.encode(hex));
    };
    for await (const chunk of title) {
      this.signal.throwIfAborted();
      await append(decoder.decode(chunk, {stream: true}));
    }
    await append(decoder.decode());
    for (const [offset, value] of [level, bytes.first, this.pageCount, Math.round(y * 1_000_000)].entries())
      await this.outlines.set(BigInt(this.outlineCount * 4 + offset), BigInt(value));
    this.outlineCount++;
  }
  async finishPage(size?: {width: number; height: number}): Promise<void> {
    if (this.marginCount > this.pageMarginFirst) {
      await this.behindText(async () => {
        for (let note = this.pageMarginFirst; note < this.marginCount; note++) {
          const rect: number[] = [];
          for (let field = 0; field < 4; field++) rect.push(Number(await this.marginRects.get(BigInt(note * 4 + field))) / 1_000_000);
          await this.append(pdfNoteMargin(rect, size?.width ?? 612, size?.height ?? 792, note - this.pageMarginFirst, this.marginCount - this.pageMarginFirst));
        }
      });
    }
    this.pageMarginFirst = this.marginCount;
    if (this.background?.size) {
      // Link retained commands; never copy a page or buffer its images in memory.
      const link = new Uint8Array(8);
      new DataView(link.buffer).setFloat64(0, this.page.first);
      await this.storage.write(this.background.last, link);
      this.page.first = this.background.first;
      this.page.last ||= this.background.last;
      this.page.size += this.background.size;
    }
    this.background = undefined;
    await this.pageWidgets.set(BigInt(this.pageCount * 2), BigInt(this.pageWidgetFirst));
    await this.pageWidgets.set(BigInt(this.pageCount * 2 + 1), BigInt(this.widgetCount));
    this.pageWidgetFirst = this.widgetCount;
    await this.pageLinks.set(BigInt(this.pageCount * 4), BigInt(this.pageLinkFirst));
    await this.pageLinks.set(BigInt(this.pageCount * 4 + 1), BigInt(this.linkCount));
    this.pageLinkFirst = this.linkCount;
    if (this.tags) {
      await this.append(this.tags.end());
      await this.tags.finishPage(this.pageCount);
    }
    if (size) {
      const pointer = this.storage.allocate(16), bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
      view.setFloat64(0, size.width); view.setFloat64(8, size.height);
      await this.storage.write(pointer, bytes);
      await this.pageSizes.set(BigInt(this.pageCount), BigInt(pointer));
    }
    await this.pageAnnotations.set(BigInt(this.pageCount * 2), BigInt(this.pageAnnotationFirst));
    await this.pageAnnotations.set(BigInt(this.pageCount * 2 + 1), BigInt(this.annotationCount));
    this.pageAnnotationFirst = this.annotationCount;
    await this.pageShadings.set(BigInt(this.pageCount), BigInt(this.shadings.first));
    this.shadings = new ByteChain(this.storage, this.signal);
    await this.pageGraphicsStates.set(BigInt(this.pageCount), BigInt(this.graphicsStates.first));
    this.graphicsStates = new ByteChain(this.storage, this.signal);
    await this.pageImages.set(BigInt(this.pageCount * 4), BigInt(this.pageImageFirst));
    await this.pageImages.set(BigInt(this.pageCount * 4 + 1), BigInt(this.imageCount - this.pageImageFirst)); this.pageImageFirst = this.imageCount;
    for (const [offset, value] of [this.page.first, this.page.size, this.pageFormFirst, this.formCount - this.pageFormFirst].entries())
      await this.pages.set(BigInt(this.pageCount * 6 + offset), BigInt(value));
    this.pageFormFirst = this.formCount;
    this.pageCount++;
    this.page = new ByteChain(this.storage, this.signal);
  }
  async pageSize(index: number): Promise<{width: number; height: number} | undefined> {
    const pointer = Number(await this.pageSizes.get(BigInt(index)));
    if (!pointer) return undefined;
    const bytes = await this.storage.read(pointer, 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
    return {width: view.getFloat64(0), height: view.getFloat64(8)};
  }
  async decoratePages(draw: (page: number, total: number) => Promise<void>): Promise<void> {
    for (let index = 0; index < this.pageCount; index++) {
      this.signal.throwIfAborted();
      const firstImage = this.imageCount, firstForm = this.formCount, firstLink = this.linkCount;
      this.decoratingPage = index;
      try { await draw(index + 1, this.pageCount); }
      finally { this.decoratingPage = undefined; }
      await this.pageLinks.set(BigInt(index * 4 + 2), BigInt(firstLink));
      await this.pageLinks.set(BigInt(index * 4 + 3), BigInt(this.linkCount));
      await this.pages.set(BigInt(index * 6 + 4), BigInt(firstForm));
      await this.pages.set(BigInt(index * 6 + 5), BigInt(this.formCount - firstForm));
      await this.pageImages.set(BigInt(index * 4 + 2), BigInt(firstImage));
      await this.pageImages.set(BigInt(index * 4 + 3), BigInt(this.imageCount - firstImage));
      if (this.page.size) {
        const link = new Uint8Array(8);
        new DataView(link.buffer).setFloat64(0, Number(await this.pages.get(BigInt(index * 6))));
        await this.storage.write(this.page.last, link);
        await this.pages.set(BigInt(index * 6), BigInt(this.page.first));
        await this.pages.set(BigInt(index * 6 + 1), (await this.pages.get(BigInt(index * 6 + 1)) ?? 0n) + BigInt(this.page.size));
        this.page = new ByteChain(this.storage, this.signal);
      }
    }
  }
  async image(image: NonNullable<Awaited<ReturnType<typeof retainPdfImage>>>, placement: {x: number; y: number; width: number; height: number; rotation?: number}, crop?: RetainedImage["crop"], opacity = 1, frameBorders?: RetainedImage["frameBorders"], frameShadow?: RetainedImage["frameShadow"], framePadding?: RetainedImage["framePadding"], drawShadow?: RetainedImage["drawShadow"], drawGlow?: RetainedImage["drawGlow"]): Promise<void> {
    if (opacity === 0) return;
    if (image.chart) { await renderDocxChart(this, this.storage, image, placement, this.context); return; }
    const rotation = placement.rotation ? docxImageRotationMatrix(placement.rotation, placement.x, placement.y, placement.width, placement.height).map(formatPdfNumber).join(" ") + " cm\n" : "";
    if (drawShadow && drawShadow.blur > 0) {
      const left = Math.min(placement.x, placement.x + placement.width), top = Math.max(placement.y, placement.y + placement.height);
      await this.append(`q\n${rotation}`);
      await renderSlideShadow(this, this.storage, this.signal, left + drawShadow.x, top - drawShadow.y,
        Math.abs(placement.width), Math.abs(placement.height), 0, drawShadow.color, drawShadow.opacity, drawShadow.blur);
      await this.append("Q\n");
    }
    if (drawGlow) {
      const {radius, color, opacity} = drawGlow;
      const left = Math.min(placement.x, placement.x + placement.width), top = Math.max(placement.y, placement.y + placement.height);
      await this.append(`q\n${rotation}`);
      await renderSlideShadow(this, this.storage, this.signal, left, top,
        Math.abs(placement.width), Math.abs(placement.height), 0, color, opacity, radius / 2, radius / 2);
      await this.append("Q\n");
    }
    const values = [image.width, image.height, image.components, Number(image.jpeg), image.position, image.size, image.alpha];
    for (const [offset, value] of values.entries()) await this.images.set(BigInt(this.imageCount * 7 + offset), BigInt(value));
    let {x, y, width, height} = placement;
    await this.append(`q\n${rotation}`);
    if (drawShadow && drawShadow.blur === 0) {
      await this.append("q\n");
      await this.fillOpacity(drawShadow.opacity);
      await this.append(`${[16, 8, 0].map(shift => (drawShadow.color >> shift & 255) / 255).join(" ")} rg\n${formatPdfNumber(Math.min(x, x + width) + drawShadow.x)} ${formatPdfNumber(Math.min(y, y + height) - drawShadow.y)} ${formatPdfNumber(Math.abs(width))} ${formatPdfNumber(Math.abs(height))} re f\nQ\n`);
    }
    if (frameShadow) {
      const box = odtPictureShadowBox(frameShadow, Math.min(x, x + width), Math.min(y, y + height), Math.abs(width), Math.abs(height));
      // Writer paints RGB frame edges, ignoring draw:shadow-opacity.
      for (const rect of box.rectangles)
        await this.append(`${frameShadow.color.join(" ")} rg\n${rect.x} ${rect.y} ${rect.width} ${rect.height} re f\n`);
      x = box.x + (width < 0 ? box.width : 0); y = box.y + (height < 0 ? box.height : 0);
      width = Math.sign(width) * box.width; height = Math.sign(height) * box.height;
    }
    if (frameBorders || framePadding) {
      const left = Math.min(x, x + width), bottom = Math.min(y, y + height);
      for (const line of odtPictureBorderLines(frameBorders ?? {}, left, bottom, Math.abs(width), Math.abs(height)))
        await this.append(`q\n${line.color.join(" ")} RG\n${line.width} w\n${line.style === "dashed" ? "[8 2.5] 0 d\n" : ""}${line.x1} ${line.y1} m ${line.x2} ${line.y2} l S\nQ\n`);
      const box = odtPictureContentBox(frameBorders, left, bottom, Math.abs(width), Math.abs(height), framePadding);
      x = box.x + (width < 0 ? box.width : 0); y = box.y + (height < 0 ? box.height : 0);
      width = Math.sign(width) * box.width; height = Math.sign(height) * box.height;
    }
    if (opacity < 1) await this.fillOpacity(opacity);
    if (crop?.some(value => value !== 0)) {
      await this.append(`${formatPdfNumber(x)} ${formatPdfNumber(y)} ${formatPdfNumber(width)} ${formatPdfNumber(height)} re\nW n\n`);
      width *= 100000 / (100000 - crop[0] - crop[2]);
      height *= 100000 / (100000 - crop[1] - crop[3]);
      x -= width * crop[0] / 100000;
      y -= height * crop[3] / 100000;
    }
    await this.append(`${formatPdfNumber(width)} 0 0 ${formatPdfNumber(height)} ${formatPdfNumber(x)} ${formatPdfNumber(y + this.bitmapOriginOffset)} cm\n/Image${this.imageCount} Do\nQ\n`); this.imageCount++;
  }
  async save(options: {sourceOdt?: ZipSealedArchive | undefined; inputPath?: string | undefined; writerPageGeometry?: boolean | undefined; subject?: {position: number; size: number} | undefined; keywords?: {position: number; size: number} | undefined; author?: {position: number; size: number} | undefined; title?: string | { position: number; size: number } | undefined; creator: string; width?: number; height?: number; filterOptions?: string | undefined; slidesAndNotes?: boolean | undefined}): Promise<{size: number; read(): AsyncGenerator<Uint8Array>}> {
    const pageSize = this.pageSize.bind(this);
    const {destinations, lastDestination, links, pageLinks, widgets, pageWidgets} = this;
    const {marginCount, storage, context, signal, encoder, pages, forms, formCount, images, pageImages, imageCount, pageCount, unicodeMappings, annotations, pageAnnotations, pageGraphicsStates, pageShadings, standardFonts, embeddedFonts, outlines, tags} = this;
    let {outlineCount} = this;
    const unicode = unicodeMappings.size > 0;
    const {sourceOdt, title, subject, keywords, author, creator, filterOptions, width = 612, height = 792} = options;
  // Keep layout sizes intact: Writer serializes only the final page through mm100.
  async function pageGeometry(page: number) {
    const size = await pageSize(page) ?? {width, height};
    if (!options.writerPageGeometry) return {...size, offset: 0};
    return docxPdfPageGeometry(size);
  }
  let selectedPages: number[] | undefined;
  let watermark: PdfWatermark | undefined;
  let pageMode: string | undefined;
  let fullScreen = false;
  let pageLayout: string | undefined;
  let exportNamedDestinations = false;
  let openBookmarkLevels = -1;
  let displayDocumentTitle: unknown, hideViewerToolbar: unknown, hideViewerMenubar: unknown, hideViewerWindowControls: unknown, resizeWindowToInitialPage: unknown, centerWindow: unknown;
  let initialPage: unknown, magnification: unknown, zoom: unknown;
  let pdfViewSelection: unknown;
  let convertDocumentTargets = false, exportRelativeFileLinks = false;
  let outputPages = pageCount, version = "1.7";
  if (filterOptions?.trim().startsWith("{")) {
    let filter: Record<string, unknown> | undefined;
    try {
      filter = JSON.parse(filterOptions) as Record<string, unknown>;
      // Empty FilterData reads Matbee's profile, whose InitialView default is 1.
      if (Object.keys(filter).length === 0) filter.InitialView = 1;
    } catch { /* Preserve LibreOffice's invalid JSON FilterData fallback. */ }
    if (filter) {
      const unwrap = (key: string) => { const value = filter[key]; return value && typeof value === "object" && "value" in value ? value.value : value; };
      displayDocumentTitle = unwrap("DisplayPDFDocumentTitle");
      hideViewerToolbar = unwrap("HideViewerToolbar");
      hideViewerMenubar = unwrap("HideViewerMenubar");
      hideViewerWindowControls = unwrap("HideViewerWindowControls");
      resizeWindowToInitialPage = unwrap("ResizeWindowToInitialPage");
      centerWindow = unwrap("CenterWindow");
      const openInFullScreenMode = unwrap("OpenInFullScreenMode");
      fullScreen = openInFullScreenMode === true || openInFullScreenMode === "true";
      initialPage = unwrap("InitialPage");
      magnification = unwrap("Magnification");
      zoom = unwrap("Zoom");
      pdfViewSelection = unwrap("PDFViewSelection");
      const convertTargets = unwrap("ConvertOOoTargetToPDFTarget");
      convertDocumentTargets = convertTargets === true || convertTargets === "true";
      const relativeLinks = unwrap("ExportLinksRelativeFsys");
      exportRelativeFileLinks = Object.keys(filter).length === 0 || relativeLinks === true || relativeLinks === "true";
      const initialView = unwrap("InitialView");
      if (initialView === 1 || initialView === "1") pageMode = "UseOutlines";
      else if (initialView === 2 || initialView === "2") pageMode = "UseThumbs";
      pageLayout = pdfPageLayout(unwrap("PageLayout"));
      watermark = PdfWatermark.fromFilter(filter, signal);
      const levels = Number(unwrap("OpenBookmarkLevels") ?? -1);
      if (Number.isInteger(levels)) openBookmarkLevels = levels;
      const bookmarks = unwrap("ExportBookmarks");
      if (bookmarks === false || bookmarks === "false") outlineCount = 0;
      const named = unwrap("ExportBookmarksToPDFDestination");
      exportNamedDestinations = named === true || named === "true";
      const range = unwrap("PageRange"), requestedVersion = unwrap("SelectPdfVersion");
      if (typeof range === "string" && range.trim()) {
        const slides = options.slidesAndNotes ? pageCount / 2 : pageCount;
        selectedPages = pdfPageIndices(range, slides);
        // Impress applies the same source-slide range to both export passes.
        if (options.slidesAndNotes) selectedPages = [...selectedPages, ...selectedPages.map(page => page + slides)];
        outputPages = selectedPages.length;
      }
      if (requestedVersion === 15 || requestedVersion === "15") version = "1.5";
      else if (requestedVersion === 16 || requestedVersion === "16") version = "1.6";
      else if (requestedVersion === 20 || requestedVersion === "20") version = "2.0";
    }
  }
  const sourceDirectory = exportRelativeFileLinks && options.inputPath
    ? encoder.encode(`file://${options.inputPath.slice(0, options.inputPath.lastIndexOf("/") + 1).split("/").map(encodeURIComponent).join("/")}`)
    : undefined;
  const archival = pdfaPart(filterOptions);
  if (archival === 1) version = "1.4";
  const object = (objectNumber: number, value: PdfRetainedOutputObject["value"]): PdfRetainedOutputObject => ({ objectNumber, generationNumber: 0, value });
  async function* kids() {
    yield encoder.encode(`<< /Type /Pages /Count ${outputPages} /Kids [`);
    for (let index = 0; index < outputPages; index++) { signal.throwIfAborted(); yield encoder.encode(`${6 + index * 2} 0 R `); }
    yield encoder.encode("] >>");
  }
  const firstForm = 6 + outputPages * 2 + imageCount * 2;
  const italicFont = firstForm + formCount;
  const unicodeFont = italicFont + 2 + standardFonts.size;
  let fontResources = [...standardFonts].map((name, index) => `/${name} ${italicFont + 2 + index} 0 R `).join("");
  const fontObjects = new ParsedCosDocument({version, bytes: new Uint8Array(), objects: new Map(), revisions: [], rootRef: cosRef(1)});
  const lastFontObject = unicodeFont + (unicode ? 3 : -1);
  fontObjects.setObject(lastFontObject, cosNumber(0));
  for (const [font, resource] of embeddedFonts) {
    signal.throwIfAborted();
    const ref = embedTrueTypeFontInCos(fontObjects, font, resource.glyphs);
    fontResources += `/${resource.name} ${ref.objectNumber} 0 R `;
  }
  if (watermark) {
    const ref = embedTrueTypeFontInCos(fontObjects, watermark.font, watermark.glyphs);
    fontResources += `/WatermarkFont ${ref.objectNumber} 0 R `;
  }
  const fonts = `/Body 4 0 R /Heading 5 0 R /Italic ${italicFont} 0 R /BoldItalic ${italicFont + 1} 0 R ${fontResources}${unicode ? `/Unicode ${unicodeFont} 0 R ` : ""}`;
  const formFonts = fonts + [...standardFonts].map((name, index) => `/${widgetFontNames[name]} ${italicFont + 2 + index} 0 R `).join("");
  const archiveFonts = new Map<ReturnType<typeof docxFontName>, ReturnType<typeof pdfaStandardFont>>();
  if (archival) for (const name of new Set<ReturnType<typeof docxFontName>>(["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique", ...standardFonts])) {
    signal.throwIfAborted();
    archiveFonts.set(name, pdfaStandardFont(fontObjects, name));
  }
  if (!archival) for (const name of standardFonts) {
    signal.throwIfAborted();
    const font = courierPdfFont(fontObjects, name);
    if (font) archiveFonts.set(name, font);
  }
  const metadata: Partial<ReturnType<typeof pdfaMetadata>> = archival ? pdfaMetadata(fontObjects, {producer: "@poe-code/pdf-ast", title: typeof title === "object" ? "" : title, author: author ? "" : undefined, subject: subject ? "" : undefined, keywords: keywords ? "" : undefined, creator}, archival) : {};
  const unicodeDictionary = cosDict({Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName("HeiseiMin-W3"), Encoding: cosName("UniJIS-UTF16-H"),
    DescendantFonts: cosArray([cosDict({Subtype: cosName("CIDFontType0"), BaseFont: cosName("HeiseiMin-W3"), CIDSystemInfo: cosDict({Registry: cosString("Adobe"), Ordering: cosString("Japan1"), Supplement: cosNumber(6)})})]), ToUnicode: cosRef(unicodeFont + 3)});
  const archivalUnicode = archival && unicode ? pdfaCjkFont(fontObjects, unicodeDictionary) : undefined;
  fontObjects.objects.delete(lastFontObject);
  const outlineRoot = Math.max(lastFontObject, ...fontObjects.objects.keys()) + 1;
  const firstAnnotation = outlineRoot + outlineCount + 1;
  const outputAnnotations = new IntegerTable(storage);
  const acroForm = this.widgetCount ? firstAnnotation : undefined;
  const outputWidgets = new IntegerTable(storage);
  let outputWidgetCount = 0, needAppearances = false;
  let nextAnnotation = firstAnnotation + (acroForm ? 1 : 0);
  for (let page = 0; page < outputPages; page++) {
    signal.throwIfAborted();
    const source = selectedPages?.[page] ?? page;
    await outputAnnotations.set(BigInt(page), BigInt(nextAnnotation));
    nextAnnotation += Number(await pageAnnotations.get(BigInt(source * 2 + 1))) - Number(await pageAnnotations.get(BigInt(source * 2)));
    for (const offset of [0, 2]) nextAnnotation += Number(await pageLinks.get(BigInt(source * 4 + offset + 1)) ?? 0n) - Number(await pageLinks.get(BigInt(source * 4 + offset)) ?? 0n);
    await outputWidgets.set(BigInt(page), BigInt(nextAnnotation));
    const count = Number(await pageWidgets.get(BigInt(source * 2 + 1))) - Number(await pageWidgets.get(BigInt(source * 2)));
    nextAnnotation += count * 2;
    const first = Number(await pageWidgets.get(BigInt(source * 2)));
    for (let widget = first; widget < first + count; widget++) {
      signal.throwIfAborted();
      if ((await widgets.get(BigInt(widget * 7 + 6))) === 3n) nextAnnotation++;
      else needAppearances = true;
    }
    outputWidgetCount += count;
  }
  const namedDestinationRoot = exportNamedDestinations && lastDestination ? nextAnnotation : undefined;
  const sourceObject = nextAnnotation + (namedDestinationRoot ? 1 : 0);
  const structureRoot = sourceObject + (sourceOdt ? 1 : 0);
  const tree = new IntegerTable(storage), ancestors: {level: number; index: number}[] = [{level: 0, index: 0}];
  const getTree = async (index: number, field: number) => Number(await tree.get(BigInt(index * 8 + field)) ?? 0n);
  const setTree = async (index: number, field: number, value: number) => tree.set(BigInt(index * 8 + field), BigInt(value));
  for (let index = 1; index <= outlineCount; index++) {
    signal.throwIfAborted();
    const level = Number(await outlines.get(BigInt((index - 1) * 4)));
    while (ancestors.at(-1)!.level >= level) ancestors.pop();
    const sourcePage = Number(await outlines.get(BigInt((index - 1) * 4 + 2)));
    const outputPage = selectedPages ? selectedPages.indexOf(sourcePage) : sourcePage;
    if (outputPage < 0) continue;
    const parent = ancestors.at(-1)!.index, previous = await getTree(parent, 2);
    await setTree(index, 0, parent);
    if (previous) { await setTree(previous, 4, index); await setTree(index, 3, previous); }
    else await setTree(parent, 1, index);
    await setTree(parent, 2, index);
    await setTree(index, 6, outputPage + 1);
    if (openBookmarkLevels >= 0 && ancestors.length >= openBookmarkLevels) await setTree(index, 7, 1);
    // Expanded ancestors count visible descendants; collapsed parents count
    // only the children that opening them would reveal. Depth follows the
    // emitted tree, including promoted headings after page selection.
    for (const ancestor of ancestors) {
      if (openBookmarkLevels < 0 || ancestors.length <= openBookmarkLevels || ancestor.index === parent && parent !== 0)
        await setTree(ancestor.index, 5, await getTree(ancestor.index, 5) + 1);
    }
    ancestors.push({level, index});
  }
  const outlineSize = await getTree(0, 1);
  async function* outlineBody(index: number) {
    yield encoder.encode(index ? `<< /Parent ${outlineRoot + await getTree(index, 0)} 0 R` : "<< /Type /Outlines");
    for (const [field, name] of ["First", "Last", "Prev", "Next"].entries()) {
      const target = await getTree(index, field + 1);
      if (target) yield encoder.encode(` /${name} ${outlineRoot + target} 0 R`);
    }
    const count = await getTree(index, 5);
    if (count) yield encoder.encode(` /Count ${await getTree(index, 7) ? -count : count}`);
    if (index) {
      const first = Number(await outlines.get(BigInt((index - 1) * 4 + 1)));
      const source = Number(await outlines.get(BigInt((index - 1) * 4 + 2)));
      const y = Number(await outlines.get(BigInt((index - 1) * 4 + 3))) / 1_000_000 + (await pageGeometry(source)).offset;
      yield encoder.encode(` /Dest [${6 + (await getTree(index, 6) - 1) * 2} 0 R /XYZ null ${formatPdfNumber(y)} null] /Title <FEFF`);
      yield* readChain(storage, first, signal);
      yield encoder.encode(">");
    }
    yield encoder.encode(" >>");
  }
  async function destination(position: number) {
    const bytes = await storage.read(position, 24), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sourcePage = view.getFloat64(0), outputPage = selectedPages ? selectedPages.indexOf(sourcePage) : sourcePage;
    if (outputPage < 0) return;
    return `[${6 + outputPage * 2} 0 R /XYZ ${formatPdfNumber(view.getFloat64(8))} ${formatPdfNumber(view.getFloat64(16) + (await pageGeometry(sourcePage)).offset)} null]`;
  }
  async function* namedDestinations() {
    // A PDF destination dictionary needs no sorted, in-memory name tree.
    yield encoder.encode("<<");
    for (let position = lastDestination; position;) {
      signal.throwIfAborted();
      const target = await destination(position);
      const bytes = await storage.read(position + 24, 24), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const name = view.getFloat64(0), size = view.getFloat64(8);
      position = view.getFloat64(16);
      if (!target) continue;
      yield encoder.encode(" /");
      for (let at = 0; at < size; at += 4096) {
        signal.throwIfAborted();
        let escaped = "";
        for (const byte of await storage.read(name + at, Math.min(4096, size - at))) {
          const char = String.fromCharCode(byte);
          escaped += byte >= 33 && byte <= 126 && !"#%()/<>[]{}".includes(char) ? char : `#${byte.toString(16).padStart(2, "0")}`;
        }
        yield encoder.encode(escaped);
      }
      yield encoder.encode(` ${target}`);
    }
    yield encoder.encode(" >>");
  }
  async function* linkAnnotations(page: number, firstObject: number) {
    for (const offset of [0, 2]) {
      const first = Number(await pageLinks.get(BigInt(page * 4 + offset)) ?? 0n), end = Number(await pageLinks.get(BigInt(page * 4 + offset + 1)) ?? 0n);
      for (let row = first; row < end; row++) {
        signal.throwIfAborted();
        const position = Number(await links.get(BigInt(row * 7))), size = Number(await links.get(BigInt(row * 7 + 1)));
        const internal = (await storage.read(position, 1))[0] === 35;
        let targetDestination: string | undefined;
        if (internal) {
          const target = await destinations.get({position: position + 1, size: size - 1});
          if (!target) continue;
          targetDestination = await destination(target.position);
          if (!targetDestination) continue;
        }
        const launch = pdfViewSelection === 1 || pdfViewSelection === "1";
        const uriDestination = pdfViewSelection === 2 || pdfViewSelection === "2";
        let extension = -1, fragment = size, pdfTarget = false;
        if ((convertDocumentTargets || launch || uriDestination) && !internal) {
          // Find the path suffix in bounded reads, leaving the authority,
          // query and fragment untouched. Replacement has the same byte size.
          let pathEnd = size, schemeEnd = -1, lastSlash = -1, authority = false;
          for (let at = 0; at < fragment; at += 4096) {
            signal.throwIfAborted();
            const bytes = await storage.read(position + at, Math.min(4096, size - at));
            for (let i = 0; i < bytes.length; i++) {
              const offset = at + i, byte = bytes[i];
              if (byte === 35) {fragment = offset; pathEnd = Math.min(pathEnd, offset); break;}
              if (byte === 63) pathEnd = Math.min(pathEnd, offset);
              if (offset >= pathEnd) continue;
              if (byte === 58 && lastSlash < 0) schemeEnd = offset;
              if (byte === 47) {
                authority = lastSlash === offset - 1 && offset === schemeEnd + 2;
                lastSlash = offset;
              }
            }
          }
          if (!authority && pathEnd >= 4) {
            const suffix = new TextDecoder().decode(await storage.read(position + pathEnd - 4, 4)).toLowerCase();
            if (convertDocumentTargets && (suffix === ".odt" || suffix === ".odm")) extension = pathEnd - 3;
            pdfTarget = suffix === ".pdf" || extension >= 0;
          }
        }
        const remoteDestination = launch && pdfTarget;
        const localLaunch = launch && !pdfTarget && fragment >= size - 1 && size >= 5 &&
          new TextDecoder().decode(await storage.read(position, 5)).toLowerCase() === "file:";
        async function* linkText(start: number, end: number, destinationName = false) {
          const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
          for (let at = start; at < end; at += 4096) {
            signal.throwIfAborted();
            let bytes = await storage.read(position + at, Math.min(4096, end - at));
            if (extension >= 0 && at < extension + 3 && at + bytes.length > extension) {
              bytes = bytes.slice();
              for (let i = Math.max(at, extension); i < Math.min(at + bytes.length, extension + 3); i++) bytes[i - at] = "pdf".charCodeAt(i - extension);
            }
            const value = decoder.decode(bytes, {stream: at + 4096 < end});
            if (!destinationName) {yield value; continue;}
            // LibreOffice encodes the literal fragment's UTF-16 units, without
            // percent-decoding or treating page= as a numeric destination.
            let name = "";
            for (let i = 0; i < value.length; i++) {
              const unit = value.charCodeAt(i);
              name += unit >= 48 && unit <= 57 || unit >= 65 && unit <= 90 || unit >= 97 && unit <= 122 || unit === 45
                ? value[i] : unit.toString(16).toUpperCase().padStart(unit > 255 ? 4 : 2, "0");
            }
            yield name;
          }
        }
        let uriStart = 0, parentDirectories = 0;
        if (sourceDirectory && !internal && size >= 8 &&
            new TextDecoder().decode(await storage.read(position, 8)).toLowerCase() === "file:///") {
          // Compare only the source directory, retaining the arbitrarily long
          // target in storage. A shared prefix must end at a directory boundary.
          uriStart = 8;
          compare: for (let at = 8; at < Math.min(size, sourceDirectory.length); at += 4096) {
            signal.throwIfAborted();
            const bytes = await storage.read(position + at, Math.min(4096, size - at, sourceDirectory.length - at));
            for (let index = 0; index < bytes.length; index++) {
              if (bytes[index] !== sourceDirectory[at + index]) break compare;
              if (bytes[index] === 47) uriStart = at + index + 1;
            }
          }
          for (let at = uriStart; at < sourceDirectory.length; at++) if (sourceDirectory[at] === 47) parentDirectories++;
        }
        async function* body() {
          const rect: number[] = [];
          for (let field = 2; field < 6; field++) rect.push(Number(await links.get(BigInt(row * 7 + field))) / 1_000_000);
          const offset = (await pageGeometry(page)).offset;
          rect[1]! += offset; rect[3]! += offset;
          if (marginCount) {
            const shift = ((await pageSize(page))?.height ?? height) / 8;
            for (let field = 0; field < 4; field++) rect[field] = rect[field]! * .75 + (field % 2 ? shift : 0);
          }
          const tag = await links.get(BigInt(row * 7 + 6));
          yield encoder.encode(`<< /Type /Annot /Subtype /Link${tag ? ` /StructParent ${firstObject + row - first}` : ""} /Rect [${rect.map(formatPdfNumber).join(" ")}] /Border [0 0 0] /A << /Type /Action `);
          if (targetDestination) yield encoder.encode(`/S /GoTo /D ${targetDestination}`);
          else {
            yield encoder.encode(remoteDestination ? "/S /GoToR /F <FEFF" : localLaunch ? "/S /Launch /F <FEFF" : "/S /URI /URI <FEFF");
            if (parentDirectories) yield encoder.encode("002e002e002f".repeat(parentDirectories));
            else if (uriStart > 0 && uriStart === size) yield encoder.encode("002e002f");
            const encodeFragment = uriDestination && pdfTarget && fragment < size;
            for await (const value of linkText(uriStart, remoteDestination || encodeFragment ? fragment : size)) {
              let hex = "";
              for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4, "0");
              yield encoder.encode(hex);
            }
            if (encodeFragment) {
              yield encoder.encode("0023");
              for await (const value of linkText(fragment + 1, size, true)) {
                let hex = "";
                for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4, "0");
                yield encoder.encode(hex);
              }
            }
            yield encoder.encode(">");
            if (remoteDestination && fragment < size - 1) {
              yield encoder.encode(" /D /");
              for await (const name of linkText(fragment + 1, size, true)) yield encoder.encode(name);
            }
          }
          yield encoder.encode(" >> >>\n");
        }
        yield {objectNumber: firstObject + row - first, body};
      }
      firstObject += end - first;
    }
  }
  async function* metadataText(value: string | {position: number; size: number} | undefined) {
    if (typeof value !== "object") { if (value !== undefined) yield value; return; }
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    for (let at = 0; at < value.size; at += 4096) {
      signal.throwIfAborted();
      yield decoder.decode(await storage.read(value.position + at, Math.min(4096, value.size - at)), {stream: true});
    }
    yield decoder.decode();
  }
  async function* info() {
    yield encoder.encode("<< /Producer ");
    yield serializeCosNodeBytes(cosString("@poe-code/pdf-ast"));
    yield encoder.encode(" /Creator ");
    yield serializeCosNodeBytes(cosString(creator));
    for (const [name, value] of [["Title", title], ["Author", author], ["Subject", subject], ["Keywords", keywords]] as const) {
      if (value === undefined) continue;
      yield encoder.encode(` /${name} <FEFF`);
      for await (const text of metadataText(value)) {
        let hex = "";
        for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
        yield encoder.encode(hex);
      }
      yield encoder.encode(">");
    }
    yield encoder.encode(" >>");
  }
  async function* xmpMetadata() {
    const original = fontObjects.resolve(metadata.Metadata);
    if (original?.kind !== "stream") return;
    const xml = new TextDecoder().decode(original.rawBytes);
    let at = 0;
    for (const [marker, value] of [['<rdf:li xml:lang="x-default">', title], ['<dc:creator><rdf:Seq><rdf:li>', author], ['<dc:description><rdf:Alt><rdf:li xml:lang="x-default">', subject], ['<pdf:Keywords>', keywords]] as const) {
      if (typeof value !== "object") continue;
      const start = xml.indexOf(marker, at) + marker.length;
      yield encoder.encode(xml.slice(at, start));
      for await (const text of metadataText(value)) yield encoder.encode(text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
      at = start;
    }
    yield encoder.encode(xml.slice(at));
  }
  const openingIndex = Number(initialPage ?? 1) - 1;
  let openingDestination: PdfCosNode | undefined;
  if (Number.isInteger(openingIndex) && openingIndex >= 0 && openingIndex < outputPages) {
    const openingHeight = (await pageGeometry(selectedPages?.[openingIndex] ?? openingIndex)).height;
    openingDestination = pdfOpeningDestination(magnification, zoom, cosRef(6 + openingIndex * 2), options.writerPageGeometry ? Math.trunc(openingHeight * 1000) / 1000 : openingHeight);
  }
  let kidsLength = 0; for await (const bytes of kids()) kidsLength += bytes.length;
  async function* widgetBorders(page: number) {
    const first = Number(await pageWidgets.get(BigInt(page * 2))), end = Number(await pageWidgets.get(BigInt(page * 2 + 1)));
    for (let widget = first; widget < end; widget++) {
      signal.throwIfAborted();
      const kind = await widgets.get(BigInt(widget * 7 + 6));
      if (kind === 1n || kind === 2n) continue;
      const rect = [];
      for (let i = 0; i < 4; i++) rect.push(Number(await widgets.get(BigInt(widget * 7 + 2 + i))) / 1_000_000);
      yield encoder.encode(`q\n${kind === 3n ? formatPdfNumber((rect[2]! - rect[0]! - 1 / 20) / 10) : "0.1"} w\n0 0 0 RG\n${[rect[0]!, rect[1]!, rect[2]! - rect[0]!, rect[3]! - rect[1]!].map(formatPdfNumber).join(" ")} re S\nQ\n`);
    }
  }
  async function* fieldReferences() {
    yield encoder.encode(`<< /NeedAppearances ${needAppearances} /DR << /Font << ${formFonts}>> >> /Fields [`);
    for (let page = 0; page < outputPages; page++) {
      const source = selectedPages?.[page] ?? page;
      const count = Number(await pageWidgets.get(BigInt(source * 2 + 1))) - Number(await pageWidgets.get(BigInt(source * 2)));
      let number = Number(await outputWidgets.get(BigInt(page)));
      const first = Number(await pageWidgets.get(BigInt(source * 2)));
      for (let index = 0; index < count; index++) {
        signal.throwIfAborted();
        yield encoder.encode(`${number} 0 R `);
        number += (await widgets.get(BigInt((first + index) * 7 + 6))) === 3n ? 3 : 2;
      }
    }
    yield encoder.encode("] >>");
  }
  async function* objects(): AsyncGenerator<PdfRetainedOutputObject | PdfSerializedOutputObject> {
    const preferences = cosDict({
      ...(fullScreen ? {NonFullScreenPageMode: cosName(pageMode ?? "UseNone")} : {}),
      ...((typeof title === "string" ? title.length : title?.size) && displayDocumentTitle !== false && displayDocumentTitle !== "false"
        ? {DisplayDocTitle: {kind: "boolean", value: true}} : {}),
      ...(hideViewerToolbar === true || hideViewerToolbar === "true" ? {HideToolbar: {kind: "boolean", value: true}} : {}),
      ...(hideViewerMenubar === true || hideViewerMenubar === "true" ? {HideMenubar: {kind: "boolean", value: true}} : {}),
      ...(hideViewerWindowControls === true || hideViewerWindowControls === "true" ? {HideWindowUI: {kind: "boolean", value: true}} : {}),
      ...(resizeWindowToInitialPage === true || resizeWindowToInitialPage === "true" ? {FitWindow: {kind: "boolean", value: true}} : {}),
      ...(centerWindow === true || centerWindow === "true" ? {CenterWindow: {kind: "boolean", value: true}} : {})
    });
    yield object(1, cosDict({ Type: cosName("Catalog"), Pages: cosRef(2), ...(outputWidgetCount ? {AcroForm: cosRef(acroForm!)} : {}), ...(openingDestination ? {OpenAction: openingDestination} : {}), ...(fullScreen || pageMode ? {PageMode: cosName(fullScreen ? "FullScreen" : pageMode!)} : {}), ...(pageLayout ? {PageLayout: cosName(pageLayout)} : {}), ...metadata, ...(outlineSize ? {Outlines: cosRef(outlineRoot)} : {}),
      ...(preferences.entries.length ? {ViewerPreferences: preferences} : {}),
      ...(namedDestinationRoot ? {Dests: cosRef(namedDestinationRoot)} : {}),
      ...(sourceOdt ? {Names: cosDict({EmbeddedFiles: cosDict({Names: cosArray([cosString("Original.odt"),
        cosDict({Type: cosName("Filespec"), F: cosString("Original.odt"), UF: cosString("Original.odt"), EF: cosDict({F: cosRef(sourceObject)})})])})})} : {}),
      ...(tags ? {StructTreeRoot: cosRef(structureRoot), MarkInfo: cosDict({Marked: {kind: "boolean", value: true}})} : {}) }));
    yield { objectNumber: 2, generationNumber: 0, body: { length: kidsLength, chunks: kids() } };
    if (typeof title === "object" || author || subject || keywords) {
      let length = 0; for await (const bytes of info()) length += bytes.length;
      yield { objectNumber: 3, generationNumber: 0, body: { length, chunks: info() } };
    } else yield object(3, cosDict({ Producer: cosString("@poe-code/pdf-ast"), ...(typeof title !== "string" ? {} : {Title: cosString(title)}), Creator: cosString(creator) }));
    for (const [index, name] of (["Helvetica", "Helvetica-Bold"] as const).entries()) yield object(4 + index, archiveFonts.get(name) ?? createStandard14FontDict(name));
    for (let index = 0; index < outputPages; index++) {
      const page = selectedPages?.[index] ?? index;
      async function* pageBody() {
        const size = await pageGeometry(page);
        yield encoder.encode(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.width} ${size.height}] /Resources << /Font << ${fonts}>> /XObject << `);
        for (const offset of [0, 2]) {
          const first = Number(await pageImages.get(BigInt(page * 4 + offset))), count = Number(await pageImages.get(BigInt(page * 4 + offset + 1)));
          for (let image = first; image < first + count; image++) yield encoder.encode(`/Image${image} ${6 + outputPages * 2 + image * 2} 0 R `);
        }
        for (const offset of [2, 4]) {
          const first = Number(await pages.get(BigInt(page * 6 + offset))), count = Number(await pages.get(BigInt(page * 6 + offset + 1)));
          for (let line = first; line < first + count; line++) yield encoder.encode(`/Form${line} ${firstForm + line} 0 R `);
        }
        yield encoder.encode('>>');
        const shadings = Number(await pageShadings.get(BigInt(page)));
        if (shadings) {
          yield encoder.encode(' /Shading << ');
          yield* readChain(storage, shadings, signal);
          yield encoder.encode('>>');
        }
        const graphicsStates = Number(await pageGraphicsStates.get(BigInt(page)));
        if (graphicsStates || watermark) {
          yield encoder.encode(' /ExtGState << ');
          if (watermark) yield encoder.encode('/WatermarkAlpha << /ca 0.5 /CA 0.5 >> ');
          yield* readChain(storage, graphicsStates, signal);
          yield encoder.encode('>>');
        }
        yield encoder.encode(` >> /Contents ${7 + index * 2} 0 R`);
        if (tags) yield encoder.encode(` /StructParents ${index}`);
        const firstNote = Number(await pageAnnotations.get(BigInt(page * 2))), end = Number(await pageAnnotations.get(BigInt(page * 2 + 1)));
        const widgetCount = Number(await pageWidgets.get(BigInt(page * 2 + 1))) - Number(await pageWidgets.get(BigInt(page * 2)));
        if (widgetCount || end > firstNote || await pageLinks.get(BigInt(page * 4 + 1)) !== await pageLinks.get(BigInt(page * 4))
          || await pageLinks.get(BigInt(page * 4 + 3)) !== await pageLinks.get(BigInt(page * 4 + 2))) {
          yield encoder.encode(" /Annots [");
          for (let note = firstNote; note < end; note++) {
            signal.throwIfAborted();
            yield encoder.encode(`${Number(await outputAnnotations.get(BigInt(index))) + note - firstNote} 0 R `);
          }
          for await (const link of linkAnnotations(page, Number(await outputAnnotations.get(BigInt(index))) + end - firstNote)) {
            yield encoder.encode(`${link.objectNumber} 0 R `);
          }
          let widgetNumber = Number(await outputWidgets.get(BigInt(index)));
          const firstWidget = Number(await pageWidgets.get(BigInt(page * 2)));
          for (let widget = 0; widget < widgetCount; widget++) {
            signal.throwIfAborted();
            yield encoder.encode(`${widgetNumber} 0 R `);
            widgetNumber += (await widgets.get(BigInt((firstWidget + widget) * 7 + 6))) === 3n ? 3 : 2;
          }
          yield encoder.encode("]");
        }
        yield encoder.encode(" >>");
      }
      let length = 0; for await (const bytes of pageBody()) length += bytes.length;
      yield {objectNumber: 6 + index * 2, generationNumber: 0, body: {length, chunks: pageBody()}};
      const size = await pageSize(page) ?? {width, height};
      const geometry = await pageGeometry(page);
      const translation = geometry.offset ? encoder.encode(`q\n1 0 0 1 0 ${geometry.offset} cm\n`) : undefined;
      const marginTransform = marginCount ? encoder.encode(`q\n0.75 0 0 0.75 0 ${size.height / 8} cm\n`) : undefined;
      async function* content() {
        if (marginTransform) yield marginTransform;
        if (translation) yield translation;
        if (watermark) yield encoder.encode("q\n");
        yield* readChain(storage, Number(await pages.get(BigInt(page * 6))), signal);
        yield* widgetBorders(page);
        if (watermark) {
          yield encoder.encode("\nQ\n");
          for (const chunk of watermark.content(size.width, size.height)) {signal.throwIfAborted(); yield encoder.encode(chunk);}
        }
        if (translation) yield encoder.encode("\nQ\n");
        if (marginTransform) yield encoder.encode("\nQ\n");
      }
      let contentLength = Number(await pages.get(BigInt(page * 6 + 1)));
      for await (const bytes of widgetBorders(page)) contentLength += bytes.length;
      if (translation) contentLength += translation.length + 3;
      if (marginTransform) contentLength += marginTransform.length + 3;
      if (watermark) {
        contentLength += 5;
        for (const chunk of watermark.content(size.width, size.height)) contentLength += encoder.encode(chunk).length;
      }
      yield {...object(7 + index * 2, cosDict({})), stream: {length: contentLength, chunks: content()}};
    }
    async function* read(position: number, size: number) {
      for (let offset = 0; offset < size; offset += 16384) { signal.throwIfAborted(); yield new Uint8Array(await storage.read(position + offset, Math.min(16384, size - offset))); }
    }
    for (let index = 0; index < imageCount; index++) {
      const get = async (offset: number) => Number(await images.get(BigInt(index * 7 + offset)));
      const width = await get(0), height = await get(1), components = await get(2), jpeg = await get(3), position = await get(4), size = await get(5), alpha = await get(6), number = 6 + outputPages * 2 + index * 2;
      const common = {Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(width), Height: cosNumber(height), BitsPerComponent: cosNumber(8)};
      yield {...object(number, cosDict({...common, ColorSpace: cosName(components === 1 ? "DeviceGray" : components === 4 ? "DeviceCMYK" : "DeviceRGB"), Filter: cosName(jpeg ? "DCTDecode" : "FlateDecode"), ...(alpha ? {SMask: cosRef(number + 1)} : {})})), stream: {length: size, chunks: read(position, size)}};
      if (alpha) yield {...object(number + 1, cosDict({...common, ColorSpace: cosName("DeviceGray")})), stream: {length: width * height, chunks: read(alpha, width * height)}};
    }
    for (let line = 0; line < formCount; line++) {
      signal.throwIfAborted();
      const first = Number(await forms.get(BigInt(line * 4))), length = Number(await forms.get(BigInt(line * 4 + 1)));
      const page = Number(await forms.get(BigInt(line * 4 + 2))), size = await pageSize(page) ?? {width, height};
      const group = await forms.get(BigInt(line * 4 + 3)) ? " /Group << /S /Transparency /K true /CS /DeviceRGB >>" : "";
      const prefix = encoder.encode(`<< /Type /XObject /Subtype /Form${group} /BBox [0 0 ${size.width} ${size.height}] /Resources << /Font << ${fonts}>> >> /Length ${length} >>\nstream\n`);
      const suffix = encoder.encode("\nendstream");
      yield {objectNumber: firstForm + line, generationNumber: 0, body: {
        length: prefix.length + length + suffix.length,
        chunks: (async function* () { yield prefix; yield* readChain(storage, first, signal); yield suffix; })()
      }};
    }
    for (const [index, name] of (["Helvetica-Oblique", "Helvetica-BoldOblique"] as const).entries())
      yield object(italicFont + index, archiveFonts.get(name) ?? createStandard14FontDict(name));
    for (const [index, name] of [...standardFonts].entries()) yield object(italicFont + 2 + index, archiveFonts.get(name) ?? createStandard14FontDict(name));
    if (unicode) {
      yield object(unicodeFont, archivalUnicode ?? cosDict({Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName("HeiseiMin-W3"), Encoding: cosName("UniJIS-UTF16-H"), DescendantFonts: cosArray([cosRef(unicodeFont + 1)]), ToUnicode: cosRef(unicodeFont + 3)}));
      yield object(unicodeFont + 1, cosDict({Type: cosName("Font"), Subtype: cosName("CIDFontType0"), BaseFont: cosName("HeiseiMin-W3"), CIDSystemInfo: cosDict({Registry: cosString("Adobe"), Ordering: cosString("Japan1"), Supplement: cosNumber(6)}), FontDescriptor: cosRef(unicodeFont + 2), DW: cosNumber(1000)}));
      yield object(unicodeFont + 2, cosDict({Type: cosName("FontDescriptor"), FontName: cosName("HeiseiMin-W3"), Flags: cosNumber(6), FontBBox: cosArray([-123, -257, 1001, 910].map(value => cosNumber(value))), ItalicAngle: cosNumber(0), Ascent: cosNumber(880), Descent: cosNumber(-120), CapHeight: cosNumber(880), StemV: cosNumber(80)}));
      const prefix = encoder.encode(`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Unicode def\n/CMapType 2 def\n3 begincodespacerange\n<0000> <D7FF>\n<E000> <FFFF>\n<D800DC00> <DBFFDFFF>\nendcodespacerange\n`);
      const suffix = encoder.encode("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
      yield {...object(unicodeFont + 3, cosDict({})), stream: {
        length: prefix.length + unicodeMappings.size + suffix.length,
        chunks: (async function* () { yield prefix; yield* readChain(storage, unicodeMappings.first, signal); yield suffix; })()
      }};
    }
    for (const object of fontObjects.objects.values()) {
      if ((typeof title === "object" || author || subject || keywords) && metadata.Metadata?.objectNumber === object.objectNumber) {
        let length = 0; for await (const bytes of xmpMetadata()) length += bytes.length;
        async function* body() {
          yield encoder.encode(`<< /Type /Metadata /Subtype /XML /Length ${length} >>\nstream\n`);
          yield* xmpMetadata();
          yield encoder.encode("\nendstream");
        }
        let bodyLength = 0; for await (const bytes of body()) bodyLength += bytes.length;
        yield { objectNumber: object.objectNumber, generationNumber: 0, body: {length: bodyLength, chunks: body()} };
      } else yield object;
    }
    if (outlineSize) for (let index = 0; index <= outlineCount; index++) {
      signal.throwIfAborted();
      if (index && !await getTree(index, 6)) continue;
      let length = 0;
      for await (const bytes of outlineBody(index)) length += bytes.length;
      yield {objectNumber: outlineRoot + index, generationNumber: 0, body: {length, chunks: outlineBody(index)}};
    }
    for (let page = 0; page < outputPages; page++) {
      const source = selectedPages?.[page] ?? page;
      const first = Number(await pageAnnotations.get(BigInt(source * 2))), end = Number(await pageAnnotations.get(BigInt(source * 2 + 1)));
      for (let note = first; note < end; note++) {
        signal.throwIfAborted();
        const rect = [], {offset} = await pageGeometry(source);
        for (let field = 0; field < 4; field++) rect.push(Number(await annotations.get(BigInt(note * 6 + 2 + field))) / 1_000_000 + (field % 2 ? offset : 0));
        if (marginCount) {
          const shift = ((await pageSize(source))?.height ?? height) / 8;
          for (let field = 0; field < 4; field++) rect[field] = rect[field]! * .75 + (field % 2 ? shift : 0);
        }
        const prefix = encoder.encode(`<< /Type /Annot /Subtype /Text /Rect [${rect.map(formatPdfNumber).join(" ")}]`);
        const pointer = Number(await annotations.get(BigInt(note * 6)));
        yield {objectNumber: Number(await outputAnnotations.get(BigInt(page))) + note - first, generationNumber: 0, body: {
          length: prefix.length + Number(await annotations.get(BigInt(note * 6 + 1))),
          chunks: (async function* () { yield prefix; yield* readChain(storage, pointer, signal); })()
        }};
      }
      for await (const link of linkAnnotations(source, Number(await outputAnnotations.get(BigInt(page))) + end - first)) {
        let length = 0; for await (const bytes of link.body()) length += bytes.length;
        yield {objectNumber: link.objectNumber, generationNumber: 0, body: {length, chunks: link.body()}};
      }
    }
    if (namedDestinationRoot) {
      let length = 0; for await (const bytes of namedDestinations()) length += bytes.length;
      yield {objectNumber: namedDestinationRoot, generationNumber: 0, body: {length, chunks: namedDestinations()}};
    }
    if (outputWidgetCount) {
      let length = 0; for await (const bytes of fieldReferences()) length += bytes.length;
      yield {objectNumber: acroForm!, generationNumber: 0, body: {length, chunks: fieldReferences()}};
      let ordinal = 0;
      for (let page = 0; page < outputPages; page++) {
        const source = selectedPages?.[page] ?? page, {offset} = await pageGeometry(source);
        const first = Number(await pageWidgets.get(BigInt(source * 2))), end = Number(await pageWidgets.get(BigInt(source * 2 + 1)));
        let number = Number(await outputWidgets.get(BigInt(page)));
        for (let widget = first; widget < end; widget++) {
          signal.throwIfAborted();
          const rect = [];
          for (let i = 0; i < 4; i++) rect.push(Number(await widgets.get(BigInt(widget * 7 + 2 + i))) / 1_000_000 + (i % 2 ? offset : 0));
          // ODT prompts inset their border; DOCX controls add one-point margins.
          const control = await widgets.get(BigInt(widget * 7 + 6));
          const checkbox = control === 3n;
          const insetX = checkbox ? 0 : control ? -1 : Math.min(2, (rect[2]! - rect[0]!) / 4), insetY = checkbox ? 0 : control ? -1 : Math.min(2, (rect[3]! - rect[1]!) / 4);
          rect[0]! += insetX; rect[2]! -= insetX; rect[1]! += insetY; rect[3]! -= insetY;
          if (marginCount) {
            const shift = ((await pageSize(source))?.height ?? height) / 8;
            for (let field = 0; field < 4; field++) rect[field] = rect[field]! * .75 + (field % 2 ? shift : 0);
          }
          const name = ++ordinal === 1 ? "Widget" : `_${ordinal}`;
          const prefix = encoder.encode(`<< /Type /Annot /Subtype /Widget /F 4 /P ${6 + page * 2} 0 R /T (${name}) /Rect [${rect.map(formatPdfNumber).join(" ")}] /DR << /Font << ${formFonts}>> >> /AP << /N ${checkbox ? `<< /Off ${number + 1} 0 R /Yes ${number + 2} 0 R >>` : `${number + 1} 0 R`} >>`);
          const pointer = Number(await widgets.get(BigInt(widget * 7))), suffix = encoder.encode(" >>");
          yield {objectNumber: number, generationNumber: 0, body: {
            length: prefix.length + Number(await widgets.get(BigInt(widget * 7 + 1))) + suffix.length,
            chunks: (async function* () {yield prefix; yield* readChain(storage, pointer, signal); yield suffix;})()
          }};
          // Text fields ask the viewer to generate their appearance. Checkboxes
          // supply both states so toggling needs no appearance regeneration.
          const appearances = ["/Tx BMC\nEMC\n"];
          if (checkbox) {
            const side = rect[2]! - rect[0]!, scale = side / 2048;
            // OpenSymbol 102.12 U+2713 outline from the recorded Writer PDF
            // (2048 units/em, 12.05pt glyph at 1.25,1.9). LICENSE.OpenSymbol.
            // A vector appearance keeps the checkmark independent of viewer fonts.
            appearances.push(`/Tx BMC\nq\n${formatPdfNumber(scale)} 0 0 ${formatPdfNumber(scale)} ${formatPdfNumber(side * 1.25 / 12.05)} ${formatPdfNumber(side * 1.9 / 12.05)} cm\n0 0 0 rg\n`
              + "1499 1569 m 1534 1518 l\n"
              + "1373.333333 1396 1208 1224.666667 1038 1004 c\n"
              + "880.666667 797.333333 754.333333 594.333333 659 395 c\n"
              + "585 346.333333 519 298.666667 461 252 c\n"
              + "371 546.666667 266.333333 718 147 766 c\n"
              + "214.333333 842.666667 280.666667 881 346 881 c\n"
              + "402 881 469.666667 787.333333 549 600 c\n"
              + "803.666667 1030 1120.333333 1353 1499 1569 c h f\nQ\nEMC\n");
          }
          for (const [state, commands] of appearances.entries()) {
            const appearance = encoder.encode(commands);
            const appearancePrefix = encoder.encode(`<< /Type /XObject /Subtype /Form /BBox [0 0 ${formatPdfNumber(rect[2]! - rect[0]!)} ${formatPdfNumber(rect[3]! - rect[1]!)}] /Resources << /Font << ${formFonts}>> >> /Length ${appearance.length} >>\nstream\n`);
            const appearanceSuffix = encoder.encode("\nendstream");
            yield {objectNumber: number + 1 + state, generationNumber: 0, body: {length: appearancePrefix.length + appearance.length + appearanceSuffix.length,
              chunks: (async function* () {yield appearancePrefix; yield appearance; yield appearanceSuffix;})()}};
          }
          number += checkbox ? 3 : 2;
        }
      }
    }
    if (sourceOdt) yield {...object(sourceObject, cosDict({Type: cosName("EmbeddedFile"), Subtype: cosName("application/vnd.oasis.opendocument.text")})),
      stream: {length: sourceOdt.size, chunks: sourceOdt.read()}};
    if (tags) yield* tags.objects(structureRoot, outputPages, outputAnnotations, pageAnnotations, selectedPages);
  }
  const output = new ByteChain(storage, signal);
  for await (const bytes of serializeRetainedCosDocumentChunks({ objects: objects(), version, rootRef: cosRef(1), infoRef: cosRef(3), idArray: fontObjects.idArray, trailer: sourceOdt ? cosDict({AdditionalStreams: cosArray([cosName("application/vnd.oasis.opendocument.text"), cosRef(sourceObject)])}) : undefined, signal, chunkBytes: 16384 }, { fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || context.cwd) })) await output.append(bytes);
  if (archival) {
    const final = new ByteChain(storage, signal);
    for await (const bytes of finalizeRetainedPdfa(readChain(storage, output.first, signal), storage, context, archival)) await final.append(bytes);
    return {size: final.size, read: () => readChain(storage, final.first, signal)};
  }
  const encrypt = pdfEncryption(filterOptions);
  if (encrypt) {
    const backing = {fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || context.cwd)};
    const source = await PdfFileSource.fromStream(backing.fs, backing.directory, readChain(storage, output.first, signal), {signal, chunkBytes: 16384});
    try {
      const final = new ByteChain(storage, signal);
      for await (const bytes of encryptRetainedPdfChunks(source, backing, {...encrypt, signal})) await final.append(bytes);
      return {size: final.size, read: () => readChain(storage, final.first, signal)};
    } finally {await source.close();}
  }
  return { size: output.size, read: () => readChain(storage, output.first, signal) };
  }
}
