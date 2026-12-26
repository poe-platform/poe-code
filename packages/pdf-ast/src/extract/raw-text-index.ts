import { inlineLinkAt, inlineLinkText } from "./inline-links.js";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { streamBidiText } from "./bidi-text-stream.js";
import { textDirectionBalance } from "./bidi-text.js";
import { continuesTextFlow, textFlowBox, textFlowDirection } from "./text-flow.js";
import {PdfTextRecordOrder} from "./text-record-order.js";
import {logicalTextGlyphs} from "./logical-text-glyphs.js";
import {orderedTextGlyphs,type PdfOrderedTextGlyph} from "./ordered-text-glyphs.js";
import { glyphText, glyphFontName, sameReplacement, type PdfTextGlyph } from "./stored-text-glyphs.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { PdfRect, PdfRgbColor, PdfLinkAnnotation } from "../ast.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import { PdfTextAccentNormalizer, type PdfTextGeometry, textDirection, sameTextLine, textWordBreak, mergeBBox, mergeWordBBox, textGlyphVisible, htmlTextAnchor, htmlTextBBox, htmlTextFontSize, htmlTextTransform } from "./text-glyphs.js";
import type { ExtractTextOptions } from "./text.js";

/** Retained extraction may borrow replacement text from caller-owned storage.
 * An explicit actualText string takes precedence. Keep storage alive until create completes. */
export type PdfRawTextGlyph = PdfTextGlyph;

export interface PdfRawTextIndexOptions extends Pick<ExtractTextOptions, "discardDiagonal" | "discardInvisible" | "clipText" | "pageBounds" | "textTransform" | "mode" | "colSpacing" | "wordBreakThreshold" | "preserveSpaces" | "splitReversedGlyphs" | "preserveMirroredOrder"> {
  /** Page-rounded high-water allocation, including records and UTF-16 text. */
  readonly maxStorageBytes?: number;
  /** Page geometry for grouping a spanning title with the text below it. */
  readonly pageWidth?: number;
  /** Retain font names, colours and glyph boundaries within each word for styled extraction. */
  readonly retainFontNames?:boolean;
  /** Shared cache budgets plus fixed scratch: one cache + 16 KiB for raw input
   * (64 KiB for stored replacements), three + 320 KiB for geometric order,
   * four + 336 KiB for logical order, five + 144 KiB for layout emission.
   * Caller-owned glyph strings and JS table metadata are not included. */
  readonly maxWorkingBytes?: number;
  readonly maxWords?: number;
  readonly maxLines?: number;
  readonly maxBlocks?: number;
  readonly signal?: AbortSignal;
}
export interface PdfStoredTextWord {
  /** Glyph fragments preserve word text and geometry without inserting spaces. */
  runs?(): AsyncGenerator<PdfStoredTextWord, void, void>;
  fontName?():AsyncGenerator<string,void,void>;
  readonly bbox: PdfRect;
  readonly htmlBBox?: PdfRect;
  readonly htmlTransform?: ReturnType<typeof htmlTextTransform>;
  readonly htmlAnchor?: readonly [number, number] | undefined;
  readonly fontSize: number;
  readonly color?: PdfRgbColor;
  text(): AsyncGenerator<string, void, void>;
}
export interface PdfStoredTextLine {
  readonly bbox: PdfRect;
  readonly baselineY: number;
  words(): AsyncGenerator<PdfStoredTextWord, void, void>;
}
export interface PdfStoredTextBlock {
  readonly flowIndex?: number;
  readonly bbox: PdfRect;
  readonly kind: "paragraph" | "heading" | "list-item";
  lines(): AsyncGenerator<PdfStoredTextLine, void, void>;
}
function maximum(value: number | undefined): number {
  if (value === undefined || value === Infinity) return Infinity;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid PDF text index limit");
  return value;
}
function bounds(record: readonly number[]): [number, number, number, number] { return [record[3]!, record[4]!, record[5]!, record[6]!]; }

/** A raw-order text hierarchy whose records and strings live on caller storage.
 * Iterators borrow the index lifetime; close after their final consumption. */
export class PdfRawTextIndex {
  private readonly backing: PagedStorage;
  private readonly signal: AbortSignal;
  private readonly textBuffer = new Uint8Array(4096);
  private allocated = 8;
  private directionBalance = 0;
  get primaryLR(): boolean { return this.directionBalance >= 0; }
  private orderStorage = 0;
  private firstBlock = 0;
  private blockCount = 0;
  private closed = false;
  private closing: Promise<void> | undefined;
  private constructor(private readonly storage: PdfIndexStorage, private readonly options: PdfRawTextIndexOptions) {
    this.signal = options.signal ?? new AbortController().signal;
    this.backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal: this.signal });
  }
  static async create(glyphs: AsyncIterable<PdfRawTextGlyph> | Iterable<PdfRawTextGlyph>, storage: PdfIndexStorage,
    options: PdfRawTextIndexOptions = {}): Promise<PdfRawTextIndex> {
    for (const value of [options.maxStorageBytes, options.maxWorkingBytes, options.maxWords, options.maxLines, options.maxBlocks]) maximum(value);
    if (maximum(options.maxWorkingBytes) < (options.mode !== undefined && options.mode !== "raw" ? (options.mode === "logical" ? 4 * defaultStorageCacheBytes + 344064 : 3 * defaultStorageCacheBytes + 327680) : defaultStorageCacheBytes + 16384)) throw new PdfError("E_LIMIT", "PDF text index working byte limit exceeded");
    options.signal?.throwIfAborted();
    const table = new PdfRawTextIndex(storage, options);
    try { await table.build(glyphs); return table; }
    catch (error) { await table.close().catch(() => {}); throw error; }
  }
  private assertOpen() { this.signal.throwIfAborted(); if (this.closed) throw new PdfError("E_CAPABILITY", "PDF text index is closed"); }
  private allocate(length: number) {
    this.assertOpen();
    const end = this.allocated + length;
    if (!Number.isSafeInteger(end) || Math.ceil(end / 16384) * 16384 + this.orderStorage > maximum(this.options.maxStorageBytes)) throw new PdfError("E_LIMIT", "PDF text index storage byte limit exceeded");
    const position = this.backing.allocate(length); this.allocated = end; return position;
  }
  private async writeRecord(position: number, values: readonly number[]) {
    const bytes = new Uint8Array(values.length*8), view = new DataView(bytes.buffer);
    values.forEach((value, index) => view.setFloat64(index * 8, value)); await this.backing.write(position, bytes);
  }
  private async link(position: number, next: number) {
    if (!position) return;
    const bytes = new Uint8Array(8); new DataView(bytes.buffer).setFloat64(0, next); await this.backing.write(position, bytes);
  }
  private async appendText(text: string) {
    const view = new DataView(this.textBuffer.buffer);
    for (let at = 0, chunks = 0; at < text.length;) {
      if (++chunks % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      this.assertOpen(); const count = Math.min(2048, text.length - at);
      const position = this.allocate(count * 2);
      for (let i = 0; i < count; i++) view.setUint16(i * 2, text.charCodeAt(at + i));
      await this.backing.write(position, this.textBuffer.subarray(0, count * 2)); at += count;
    }
  }
  private async build(source: AsyncIterable<PdfRawTextGlyph> | Iterable<PdfRawTextGlyph>) {
    const ordered=this.options.mode!==undefined&&this.options.mode!=="raw";
    const backing={allocate:(length:number)=>this.allocate(length),read:this.backing.read.bind(this.backing),write:this.backing.write.bind(this.backing)};
    const orderOptions={...this.options,accountStorage:(delta:number)=>{
      const total=this.orderStorage+delta;
      if(total+Math.ceil(this.allocated/16384)*16384>maximum(this.options.maxStorageBytes))throw new PdfError("E_LIMIT","PDF text index storage byte limit exceeded");
      this.orderStorage=total;
    }};
    const sorted=ordered?orderedTextGlyphs(source,backing,this.storage,orderOptions):undefined;
    const input=sorted?(this.options.mode === "logical"?logicalTextGlyphs(sorted,backing,this.storage,orderOptions):sorted):source;
    type Box = [number, number, number, number];
    type Line = { direction: ReturnType<typeof textDirection>; vertical: boolean; type3Size: number | undefined; baseline: number; firstWord: number; lastWord: number; count: number; bbox?: Box; fontSize: number; prefix: string; prefixStarted: boolean };
    type Block = { direction: ReturnType<typeof textDirection>; kind: number; firstLine: number; count: number; bbox: Box };
    let line: Line | undefined, block: Block | undefined, previousLine: { direction: ReturnType<typeof textDirection>; bbox: Box; baseline: number; fontSize: number } | undefined;
    let word: { first: PdfTextGeometry; position: number; start: number; units: number; bbox: Box; fontSize: number; fontPosition:number; fontUnits:number; color: PdfRgbColor; firstRun: number; lastRun: number; runCount: number } | undefined;
    let run: { htmlTransform: ReturnType<typeof htmlTextTransform>; htmlBBox: Box; htmlAnchor: readonly [number, number] | undefined; start: number; units: number; bbox: Box; fontSize: number; fontPosition: number; fontUnits: number; color: PdfRgbColor } | undefined;
    let previousGlyph: PdfTextGeometry | undefined, previousSpace = false;
    let lineReference: PdfTextGeometry | undefined, lastGlyph: PdfTextGeometry | undefined;
    let wordCount = 0, lineCount = 0, lastLine = 0, lastBlock = 0, work = 0;
    const flushRun = async () => {
      if (!run || !word) return;
      const position = this.allocate(184);
      await this.writeRecord(position, [0, run.start, run.units, ...run.bbox, run.fontSize, run.fontPosition, run.fontUnits, run.color.r, run.color.g, run.color.b, ...(run.htmlAnchor ?? [NaN, NaN]), ...run.htmlBBox, ...(run.htmlTransform ?? [1, 0, 0, 1])]);
      await this.link(word.lastRun, position); word.firstRun ||= position; word.lastRun = position; word.runCount++;
      run = undefined;
    };
    const sameFont = async (glyph: PdfRawTextGlyph) => {
      if (!run || run.fontSize !== htmlTextFontSize(glyph) || run.color.r !== glyph.color.r || run.color.g !== glyph.color.g || run.color.b !== glyph.color.b) return false;
      let units = 0;
      for await (const part of glyphFontName(glyph, this.signal)) {
        if (units + part.length > run.fontUnits) return false;
        const bytes = await this.backing.read(run.fontPosition + units * 2, part.length * 2);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let i = 0; i < part.length; i++) if (view.getUint16(i * 2) !== part.charCodeAt(i)) return false;
        units += part.length;
      }
      return units === run.fontUnits;
    };
    const flushWord = async () => {
      if (!word || !line) return;
      await flushRun();
      await this.writeRecord(word.position, [0, this.options.retainFontNames ? word.firstRun : word.start, this.options.retainFontNames ? word.runCount : word.units, ...word.bbox, word.fontSize,...(this.options.retainFontNames?[word.fontPosition,word.fontUnits,word.color.r,word.color.g,word.color.b]:[])]);
      await this.link(line.lastWord, word.position); line.firstWord ||= word.position; line.lastWord = word.position;
      if (!line.count++) line.fontSize = word.fontSize;
      line.bbox = line.bbox ? mergeBBox(line.bbox, word.bbox) : word.bbox; word = undefined; previousGlyph = undefined;
    };
    const flushBlock = async () => {
      if (!block) return;
      if (this.blockCount >= maximum(this.options.maxBlocks)) throw new PdfError("E_LIMIT", "PDF text block limit exceeded");
      const position = this.allocate(80); await this.writeRecord(position, [0, block.firstLine, block.count, ...block.bbox, block.kind, block.direction.ux, block.direction.uy]);
      await this.link(lastBlock, position); this.firstBlock ||= position; lastBlock = position; this.blockCount++; block = undefined;
    };
    const flushLine = async () => {
      await flushWord(); if (!line?.count) { line = undefined; return; }
      if (lineCount >= maximum(this.options.maxLines)) throw new PdfError("E_LIMIT", "PDF text line limit exceeded");
      // Preserve writing mode after glyph storage is released; layout must not merge vertical columns.
      const position = this.allocate(72); await this.writeRecord(position, [0, line.firstWord, line.count, ...line.bbox!, line.baseline, Number(line.vertical)]);
      await this.link(lastLine, position); lastLine = position; lineCount++;
      const prefix = line.prefix, kind = line.fontSize >= 15 ? 1 : prefix.startsWith("•") || ((prefix.startsWith("-") || prefix.startsWith("*")) && (prefix[1] === " " || prefix[1] === "\t")) ? 2 : 0;
      const gap = previousLine ? previousLine.direction.normal - line.direction.normal : 0;
      const box = textFlowBox(line.bbox!, line.direction);
      const previousBox = previousLine && textFlowBox(previousLine.bbox, previousLine.direction);
      const sameDirection = previousLine && previousLine.direction.ux * line.direction.ux + previousLine.direction.uy * line.direction.uy > 0.85;
      const sameKind = block?.kind === kind && (kind === 0 || (ordered && kind === 1 && line.fontSize === previousLine?.fontSize));
      const midpoint = (this.options.pageWidth ?? 0) / 2;
      const belowSpanningTitle = this.options.mode === "logical" && previousLine && previousLine.bbox[0] < midpoint - 18 && previousLine.bbox[2] > midpoint + 18 && line.bbox![2] <= midpoint + 18 && gap > 0 && gap <= previousLine.fontSize * 3;
      const beside = ordered && this.options.colSpacing !== undefined && previousLine && gap === 0
        && box[0] >= previousBox![2] && box[0] - previousBox![2] <= Math.max(previousLine.fontSize, line.fontSize) * this.options.colSpacing;
      const sameBlock = sameDirection && (belowSpanningTitle || sameKind && previousLine && (beside || ((line.type3Size!==undefined ? gap >= 0 : gap > 0) && gap <= previousLine.fontSize * 1.5 && Math.abs(box[0] - previousBox![0]) < previousLine.fontSize * 5)))
        && (line.direction.ux === 1 || continuesTextFlow(previousBox!, previousLine!.fontSize, box, line.fontSize));
      if (!sameBlock) { await flushBlock(); block = { direction: line.direction, kind, firstLine: position, count: 1, bbox: line.bbox! }; }
      else { block!.count++; block!.bbox = mergeBBox(block!.bbox, line.bbox!); }
      previousLine = { direction: line.direction, bbox: line.bbox!, baseline: line.baseline, fontSize: line.type3Size ?? line.fontSize }; line = undefined;
    };
    const accents = new PdfTextAccentNormalizer();
    const accept = async (glyph: PdfRawTextGlyph) => {
      this.assertOpen();
      // Stored text is decoded below; visibility only inspects geometry.
      if (!textGlyphVisible(glyph, this.options)) return;
      if (!ordered) glyph = accents.push(glyph);
      const text = glyphText(glyph, this.signal);
      try {
        let part = await text.next(); if (part.done) return;
        const possibleSpace = part.value === " " || part.value === "\t";
        const next = possibleSpace ? await text.next() : undefined;
        const direction = textFlowDirection(glyph, this.options.preserveMirroredOrder);
        if (line && (ordered ? (glyph as PdfOrderedTextGlyph).lineStart
          : !sameTextLine(direction.diagonal ? lastGlyph! : lineReference!, glyph, true, this.options.preserveMirroredOrder, this.options.wordBreakThreshold)
            || !sameTextLine(lastGlyph!, glyph, true, this.options.preserveMirroredOrder, this.options.wordBreakThreshold))) await flushLine();
        const geometry: PdfTextGeometry = { matrix: [...glyph.matrix], ...(glyph.vertical ? {vertical:true} : {}), bbox: [...glyph.bbox], baselineY: glyph.baselineY, fontSize: glyph.fontSize, advanceWidth: glyph.advanceWidth };
        if (!line) { lineReference = geometry; lastGlyph = geometry; }
        line ??= { direction, vertical: glyph.vertical === true, type3Size: ordered && (glyph as PdfOrderedTextGlyph).wordStart!==undefined ? glyph.type3FontSize : undefined, baseline: glyph.baselineY, firstWord: 0, lastWord: 0, count: 0, fontSize: 12, prefix: "", prefixStarted: false };
        // Match buffered layout: use body text, not a leading raised marker.
        if (this.options.mode === "layout" && glyph.fontSize > lineReference!.fontSize) {
          lineReference = geometry;
          line.baseline = glyph.baselineY;
        }

        if (!this.options.preserveSpaces && possibleSpace && next?.done) { await flushWord(); return; }
        const wordStart=ordered?(glyph as PdfOrderedTextGlyph).wordStart:undefined;
        // Match buffered extraction: a retained space already separates words.
        const space = possibleSpace && next?.done === true;
        const separated = this.options.preserveSpaces && previousGlyph && (previousSpace || space);
        if (!separated && (wordStart===true || (wordStart===undefined && previousGlyph && textWordBreak(previousGlyph, glyph, !ordered, this.options.wordBreakThreshold, 0, undefined, this.options.preserveMirroredOrder)))) await flushWord();
        const observe = (text: string) => {
          if (line!.prefix.length >= 2) return; const part = line!.prefixStarted ? text : text.trimStart();
          if (part.length) { line!.prefixStarted = true; line!.prefix += part.slice(0, 2 - line!.prefix.length); }
        };
        if (!word) {
          if (wordCount >= maximum(this.options.maxWords)) throw new PdfError("E_LIMIT", "PDF text word limit exceeded");
          const recordBytes=this.options.retainFontNames?104:64,position = this.allocate(recordBytes); word = { first: geometry, position, start: position + recordBytes, units: 0, bbox: [...glyph.bbox], fontSize: glyph.type3FontSize ?? glyph.fontSize,fontPosition:0,fontUnits:0,color:{...glyph.color},firstRun:0,lastRun:0,runCount:0 }; wordCount++;
          if (line.count) observe(" ");
        }
        if (this.options.retainFontNames) {
          // HTML link boundaries can fall inside a same-font word. Keep each
          // glyph's geometry, while sharing the font name with its predecessor.
          const previousRun = run, reuseFont = await sameFont(glyph);
          await flushRun();
          const fontPosition = previousRun && reuseFont ? previousRun.fontPosition : this.allocate(0);
          let fontUnits = previousRun && reuseFont ? previousRun.fontUnits : 0;
          if (!reuseFont) {
            for await (const part of glyphFontName(glyph, this.signal)) { await this.appendText(part); fontUnits += part.length; }
          }
          const htmlBBox = htmlTextBBox(glyph);
          run = { htmlTransform: htmlTextTransform(glyph), htmlBBox, htmlAnchor: htmlTextAnchor({ ...glyph, bbox: htmlBBox }), start: this.allocate(0), units: 0, bbox: [...glyph.bbox], fontSize: htmlTextFontSize(glyph), fontPosition, fontUnits, color: {...glyph.color} };
          if (!word.runCount) { word.fontPosition = fontPosition; word.fontUnits = fontUnits; }
        }
        let lookahead = next;
        while (!part.done) {
          this.directionBalance += textDirectionBalance(part.value);
          observe(part.value); await this.appendText(part.value); word.units += part.value.length; if (run) run.units += part.value.length;
          part = lookahead ?? await text.next(); lookahead = undefined;
        }
        word.bbox = line.type3Size === undefined ? mergeWordBBox(word.bbox, word.first, glyph) : mergeBBox(word.bbox, glyph.bbox);
        previousGlyph = geometry; previousSpace = space; lastGlyph = geometry;
      } finally { await text.return(); }
    };
    let pending: PdfRawTextGlyph | undefined;
    const iterator = Symbol.asyncIterator in input ? input[Symbol.asyncIterator]() : input[Symbol.iterator]();
    let complete = false, failed = false;
    try {
      while (true) {
        this.assertOpen(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); this.signal.throwIfAborted();
        const next = await iterator.next(); if (next.done) { complete = true; break; }
        const glyph = next.value;
        if(ordered){await accept(glyph);continue;}
        if (glyph.actualText === undefined && glyph.storedActualText && maximum(this.options.maxWorkingBytes) < defaultStorageCacheBytes + 65536) throw new PdfError("E_LIMIT", "PDF text index working byte limit exceeded");
        // Paint captures/outlines are irrelevant to text grouping. Do not retain
        // them with ActualText's one pending normalized glyph.
        const projected: PdfRawTextGlyph = { charCode: glyph.charCode, unicode: glyph.unicode, renderMode: glyph.renderMode, bbox: [...glyph.bbox], baselineY: glyph.baselineY,
          advanceWidth: glyph.advanceWidth, matrix: [...glyph.matrix], ...(glyph.vertical ? {vertical:true} : {}), fontSize: glyph.fontSize, ...(glyph.type3HtmlFontSize !== undefined ? { type3HtmlFontSize: glyph.type3HtmlFontSize } : {}), ...(glyph.type3FontSize !== undefined ? { type3FontSize: glyph.type3FontSize } : {}), fontName: this.options.retainFontNames?glyph.fontName:"", color: { ...glyph.color },
          ...(this.options.retainFontNames&&glyph.storedFontName?{storedFontName:{...glyph.storedFontName}}:{}),
          ...(glyph.actualTextSpan !== undefined ? { actualTextSpan: glyph.actualTextSpan } : {}),
          ...(glyph.actualText !== undefined ? { actualText: glyph.actualText } : {}), ...(glyph.storedActualText ? { storedActualText: { ...glyph.storedActualText } } : {}), ...(glyph.mcid !== undefined ? { mcid: glyph.mcid } : {}),
          ...(glyph.clipRect ? { clipRect: [...glyph.clipRect] } : {}) };
        if (pending && pending.mcid === projected.mcid && await sameReplacement(pending, projected, this.signal)) {
          pending = { ...pending, bbox: mergeBBox(pending.bbox, projected.bbox), advanceWidth: pending.advanceWidth + projected.advanceWidth };
        } else {
          if (pending) await accept(pending);
          pending = undefined;
          if (projected.actualText !== undefined || projected.storedActualText) pending = projected;
          else await accept(projected);
        }
      }
      if (pending) await accept(pending);
      await flushLine(); await flushBlock();
    } catch (error) { failed = true; throw error; }
    finally { if (!complete) try { await iterator.return?.(); } catch (error) { if (!failed) await Promise.reject(error); } }
  }
  private async *records(position: number, count: number,recordBytes=64): AsyncGenerator<number[], void, void> {
    for (let i = 0; i < count; i++) {
      if ((i + 1) % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      this.assertOpen(); const bytes = await this.backing.read(position, recordBytes), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const values = Array.from({ length: recordBytes/8 }, (_, index) => view.getFloat64(index * 8)); position = values[0]!; yield values;
    }
  }
  private async *text(position: number, units: number): AsyncGenerator<string, void, void> {
    let high = "";
    for (let offset = 0, chunks = 0; offset < units;) {
      if (++chunks % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      this.assertOpen(); const count = Math.min(2048, units - offset), bytes = await this.backing.read(position + offset * 2, count * 2);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), codes = new Uint16Array(count);
      for (let i = 0; i < count; i++) codes[i] = view.getUint16(i * 2);
      let value = high + String.fromCharCode(...codes); high = ""; offset += count;
      const last = value.charCodeAt(value.length - 1);
      if (last >= 0xd800 && last <= 0xdbff && offset < units) { high = value.at(-1)!; value = value.slice(0, -1); }
      if (value) yield value;
    }
    if (high) yield high;
  }
  private async *wordText(word: readonly number[]): AsyncGenerator<string, void, void> {
    if (this.options.retainFontNames) {
      for await (const run of this.records(word[1]!, word[2]!, 184)) yield* this.text(run[1]!, run[2]!);
    } else yield* this.text(word[1]!, word[2]!);
  }
  private async *runs(position: number, count: number): AsyncGenerator<PdfStoredTextWord, void, void> {
    for await (const run of this.records(position, count, 184)) yield {
      htmlTransform: run[19] === 1 ? undefined : [run[19]!, run[20]!, run[21]!, run[22]!],
      htmlBBox: [run[15]!, run[16]!, run[17]!, run[18]!],
      htmlAnchor: Number.isNaN(run[13]!) ? undefined : [run[13]!, run[14]!],
      fontName: () => this.text(run[8]!, run[9]!), color: {r:run[10]!,g:run[11]!,b:run[12]!},
      bbox: bounds(run), fontSize: run[7]!, text: () => this.text(run[1]!, run[2]!)
    };
  }
  private async *words(position: number, count: number): AsyncGenerator<PdfStoredTextWord, void, void> {
    for await (const word of this.records(position, count,this.options.retainFontNames?104:64)) yield {...(this.options.retainFontNames?{fontName:()=>this.text(word[8]!,word[9]!),color:{r:word[10]!,g:word[11]!,b:word[12]!},runs:()=>this.runs(word[1]!,word[2]!)}:{}), bbox: bounds(word), fontSize: word[7]!, text: () => this.wordText(word) };
  }
  private async *lines(position: number, count: number): AsyncGenerator<PdfStoredTextLine, void, void> {
    for await (const line of this.records(position, count)) yield { bbox: bounds(line), baselineY: line[7]!, words: () => this.words(line[1]!, line[2]!) };
  }
  async *blocks(): AsyncGenerator<PdfStoredTextBlock, void, void> {
    this.assertOpen();
    let previous: PdfRect | undefined, previousDirection: { ux: number; uy: number } | undefined, previousFontSize = 0, flowIndex = 0, blockIndex = 0;
    for await (const block of this.records(this.firstBlock, this.blockCount, 80)) {
      blockIndex++;
      let fontSize = 12, lastFontSize = 12, index = 0;
      let lastBox: PdfRect = bounds(block);
      for await (const line of this.lines(block[1]!, block[2]!)) {
        if (index === 0 || index === block[2]! - 1) {
          for await (const word of line.words()) { lastFontSize = word.fontSize; break; }
          if (index === 0) fontSize = lastFontSize;
        }
        lastBox = line.bbox; index++;
      }
      const bbox = bounds(block);
      const direction = { ux: block[8]!, uy: block[9]! };
      let flowBox = textFlowBox(bbox, direction);
      // Look through connected following blocks when a caption supplies the
      // horizontal overlap with a centered heading. Keep only geometry in memory.
      if (previous && (flowBox[0] > previous[2] || flowBox[2] < previous[0])) {
        let tailBox = textFlowBox(lastBox, direction), tailFontSize = lastFontSize;
        for await (const next of this.records(block[0]!, this.blockCount - blockIndex, 80)) {
          const nextDirection = { ux: next[8]!, uy: next[9]! };
          let firstSize = 12, lastSize = 12, count = 0, nextLastBox: PdfRect = bounds(next);
          for await (const line of this.lines(next[1]!, next[2]!)) {
            if (count === 0 || count === next[2]! - 1) {
              for await (const word of line.words()) { lastSize = word.fontSize; break; }
              if (count === 0) firstSize = lastSize;
            }
            nextLastBox = line.bbox; count++;
          }
          const nextBox = textFlowBox(bounds(next), nextDirection);
          if (direction.ux * nextDirection.ux + direction.uy * nextDirection.uy <= 0.85
            || !continuesTextFlow(tailBox, tailFontSize, nextBox, firstSize)) break;
          flowBox = mergeBBox(flowBox, nextBox);
          if (flowBox[0] <= previous[2] && flowBox[2] >= previous[0]) break;
          tailBox = textFlowBox(nextLastBox, nextDirection); tailFontSize = lastSize;
        }
      }
      if (previous && (previousDirection!.ux * direction.ux + previousDirection!.uy * direction.uy <= 0.85
        || !continuesTextFlow(previous, previousFontSize, flowBox, fontSize))) flowIndex++;
      previousDirection = direction;
      previous = textFlowBox(lastBox, direction); previousFontSize = lastFontSize;
      yield {
        kind: block[7] === 1 ? "heading" : block[7] === 2 ? "list-item" : "paragraph", bbox, flowIndex,
        lines: () => this.lines(block[1]!, block[2]!),
      };
    }
  }
  /** Stream physical rows; sorting and merge arrays stay in caller backing.
   * Replaying a row twice trims an arbitrarily long whitespace suffix without
   * retaining it, while preserving all interior whitespace and fixed spacing. */
  async *layoutText(options: Pick<ExtractTextOptions,"fixedPitch"|"lineSpacing"|"inlineLinks"|"textTransform"> & {readonly crop?:PdfRect} = {}): AsyncGenerator<string,void,void> {
    this.assertOpen();
    if(maximum(this.options.maxWorkingBytes)<5 * defaultStorageCacheBytes + 147456)throw new PdfError("E_LIMIT","PDF layout working byte limit exceeded");
    const crop=options.crop,{backing,storage,firstBlock,blockCount}=this;
    const assertOpen=this.assertOpen.bind(this),records=this.records.bind(this),allocate=this.allocate.bind(this),writeRecord=this.writeRecord.bind(this),wordText=this.wordText.bind(this);
    const selected=(box:PdfRect)=>!crop||((box[0]+box[2])/2>=crop[0]&&(box[0]+box[2])/2<=crop[2]&&(box[1]+box[3])/2>=crop[1]&&(box[1]+box[3])/2<=crop[3]);
    const read=async(position:number,size=64)=>{assertOpen();const bytes=await backing.read(position,size),view=new DataView(bytes.buffer,bytes.byteOffset,size);return Array.from({length:size/8},(_,i)=>view.getFloat64(i*8));};
    async function* positions(position:number,count:number){for(let i=0;i<count;i++){assertOpen();if(i&&i%64===0)await new Promise<void>(resolve=>setTimeout(resolve,0));yield position;position=(await read(position))[0]!;}}
    const sortOptions={...this.options,accountStorage:(delta:number)=>{const total=this.orderStorage+delta;if(total+Math.ceil(this.allocated/16384)*16384>maximum(this.options.maxStorageBytes))throw new PdfError("E_LIMIT","PDF text index storage byte limit exceeded");this.orderStorage=total;}};
    const fixed=options.fixedPitch!==undefined&&options.fixedPitch>0;
    // Layout copies append text width and assigned column to the line record.
    // Keep their original order linked for the baseline-tolerance sort below.
    let firstLayoutLine=0,lastLayoutLine=0;
    async function* lines(){for await(const block of records(firstBlock,blockCount))for await(const position of positions(block[1]!,block[2]!)){
      const line=await read(position,72);let box:PdfRect|undefined,width=0;
      for await(const word of records(line[1]!,line[2]!))if(selected(bounds(word))){width+=word[2]!+(box?1:0);box=box?mergeBBox(box,bounds(word)):bounds(word);}
      if(!box)continue;
      if(!crop&&fixed)yield position;
      else{
        const at=allocate(fixed?72:88);
        await writeRecord(at,[0,line[1]!,line[2]!,...box,line[7]!,line[8]!,...(fixed?[]:[width,0])]);
        if(!fixed){
          if(lastLayoutLine)await writeRecord(lastLayoutLine,[at]);
          firstLayoutLine||=at;lastLayoutLine=at;
        }
        yield at;
      }
    }}
    async function* columnLines(){
      if(fixed){yield* lines();return;}
      // Assign the same text columns as formatExtractedPageText, on caller storage.
      const horizontal=await PdfTextRecordOrder.create(lines(),async(a,b)=>(await read(a))[3]!-(await read(b))[3]!,storage,sortOptions);
      let failed=false;
      try{
        let previousLeft = NaN, previousColumn = 0;
        // Keep the column frontier in horizontal order, separate from the
        // linked page-order records. Prefix scans then read sequential chunks.
        let columns=0,columnBytes=0;
        for await(const position of horizontal.values()){
          const line=await read(position,88);let column=previousColumn;
          if(line[8])continue;
          // Equal left edges have the same assigned column: each intervening
          // line contributes that column plus zero. Dense tables paint hundreds
          // of cells at each edge, so replay predecessors only once per edge.
          if(line[3]!==previousLeft){
            column=0;
            for(let at=0;at<columnBytes;at+=4096){
              if(at&&at%65536===0)await new Promise<void>(resolve=>setTimeout(resolve,0));
              assertOpen();
              const bytes=await backing.read(columns+at,Math.min(4096,columnBytes-at)),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
              for(let i=0;i<bytes.length;i+=32){
                const left=view.getFloat64(i),right=view.getFloat64(i+8),width=view.getFloat64(i+16),start=view.getFloat64(i+24);
                const offset=line[3]!>right?width+3:right===left?0:Math.trunc((line[3]!-left)/(right-left)*width);
                column=Math.max(column,start+offset);
              }
            }
          }
          previousLeft=Number.isFinite(line[3])&&line[5]!>=line[3]!?line[3]!:NaN;
          previousColumn=column;
          const at=allocate(32);if(!columnBytes)columns=at;
          await writeRecord(at,[line[3]!,line[5]!,line[9]!,column]);columnBytes+=32;
          await writeRecord(position+80,[column]);
        }
      }catch(error){failed=true;throw error;}finally{await horizontal.close().catch(error=>{if(!failed)throw error;});}
      for(let position=firstLayoutLine;position;position=(await read(position))[0]!)yield position;
    }
    const order=await PdfTextRecordOrder.create(columnLines(),async(a,b)=>{const x=await read(a,72),y=await read(b,72);return x[8]&&y[8]?y[3]!-x[3]!||y[7]!-x[7]!:y[6]!-x[6]!||x[3]!-y[3]!;},this.storage,sortOptions);
    // Sort each top-edge baseline band left to right, then split occupied
    // columns back into distinct output rows. All ordering stays in backing.
    async function* fragments(){
      const source=order.values();let failed=false;
      try{
        let next=await source.next(),pending=next.done?undefined:{position:next.value,record:await read(next.value,72)};
        while(pending){
          const reference=pending.record[7]!,size=Math.abs((await read(pending.record[1]!))[7]!),vertical=!!pending.record[8];
          async function* band(){
            let previous=pending!.record,previousSize=size;
            do{
              previous=pending!.record;
              previousSize=Math.abs((await read(pending!.record[1]!))[7]!);
              yield pending!.position;
              next=await source.next();pending=next.done?undefined:{position:next.value,record:await read(next.value,72)};
            // Match buffered bands: a large heading must not bridge smaller
            // paragraph baselines before the left-to-right sort.
            }while(pending&&!vertical&&!pending.record[8]&&Math.abs(reference-pending.record[7]!)<size*0.5
              &&(previous[5]!<=pending.record[3]!||pending.record[5]!<=previous[3]!
                ||Math.abs(previous[7]!-pending.record[7]!)<=previousSize*0.5));
          }
          const sorted=await PdfTextRecordOrder.create(band(),async(a,b)=>(await read(a))[3]!-(await read(b))[3]!,storage,sortOptions);let bandFailed=false;
          try{
            let previous:number[]|undefined,previousSize=0;
            for await(const position of sorted.values()){
              const record=await read(position,fixed||vertical?72:88);
              const rowStart=!previous||(record[7]!==previous[7]&&(fixed||vertical?record[3]!<previous[5]!:record[10]!<previous[10]!+previous[9]!))||Math.abs(previous[7]!-record[7]!)>previousSize*0.5;
              yield {position,record,rowStart};
              previous=record;previousSize=Math.abs((await read(record[1]!))[7]!);
            }
          }catch(error){bandFailed=true;throw error;}finally{await sorted.close().catch(error=>{if(!bandFailed)throw error;});}
        }
      }catch(error){failed=true;throw error;}finally{await source.return().catch(error=>{if(!failed)throw error;});}
    }
    const cursor=fragments();let failed=false,previousY:number|undefined,previousEndY=0,previousFontSize=12,previousVertical=false;
    try{
      let next=await cursor.next(),pending=next.done?undefined:next.value;
      let rows=0;
      while(pending){assertOpen();if(++rows%64===0){await new Promise<void>(resolve=>setTimeout(resolve,0));assertOpen();}const reference=pending.record[7]!,vertical=!!pending.record[8];
        async function* group(){do{yield pending!.position;next=await cursor.next();pending=next.done?undefined:next.value;}while(pending&&!pending.rowStart);}
        const row=await PdfTextRecordOrder.create(group(),async(a,b)=>(await read(a))[3]!-(await read(b))[3]!,this.storage,sortOptions);let rowFailed=false;
        try{
          let baseline=reference;for await(const position of row.values()){baseline=(await read(position))[7]!;break;}
          if(previousY!==undefined){
            const blanks=vertical||previousVertical?0:options.lineSpacing!==undefined&&options.lineSpacing>0
              ?Math.max(0,Math.min(40,Math.round((previousY-baseline)/options.lineSpacing)-1))
              :Math.max(0,Math.min(4,Math.trunc((previousEndY-baseline)/previousFontSize)-1));
            yield "\n".repeat(1+blanks);
          }
          previousY=baseline;previousVertical=vertical;
          for await(const position of row.values()){
            const line=await read(position);previousEndY=line[7]!;
            for await(const word of records(line[1]!,line[2]!))if(selected(bounds(word))){previousFontSize=word[7]!>0?word[7]!:12;break;}
          }
          const pitch=fixed?options.fixedPitch!:6;
          async function* words(){for await(const linePosition of row.values()){const line=await read(linePosition);for await(const wordPosition of positions(line[1]!,line[2]!)){if(selected(bounds(await read(wordPosition))))yield wordPosition;}}}
          const wordOrder=fixed&&!vertical?await PdfTextRecordOrder.create(words(),async(a,b)=>(await read(a))[3]!-(await read(b))[3]!,storage,sortOptions):undefined;
          let wordsFailed=false;
          try{
            async function* content(){let length=0;
              if(wordOrder){for await(const position of wordOrder.values()){
                const word=await read(position),column=Math.max(0,Math.round(word[3]!/pitch));
                if(column<length){yield {text:"\n",separator:true};length=0;}
                const spaces=Math.min(80,column-length);
                if(spaces){length+=spaces;yield {text:" ".repeat(spaces),separator:true};}
                for await(const part of wordText(word)){length+=part.length;yield {text:part,separator:false};}
              }
                if(options.inlineLinks){let previous:PdfLinkAnnotation|undefined;
                  for await(const position of wordOrder.values()){const current=inlineLinkAt(bounds(await read(position)),options);if(previous!==current)yield {text:inlineLinkText(previous),separator:false};previous=current;}
                  yield {text:inlineLinkText(previous),separator:false};}
              }
              else for await(const position of row.values()){const line=await read(position),bytes=vertical?undefined:await backing.read(position+80,8),column=bytes?new DataView(bytes.buffer,bytes.byteOffset,8).getFloat64(0):0,spaces=Math.max(length>0?1:0,column-length);length+=spaces;for(let remaining=spaces;remaining>0;){assertOpen();const count=Math.min(2048,remaining);yield {text:" ".repeat(count),separator:true};remaining-=count;}let seen=false;for await(const word of records(line[1]!,line[2]!)){if(!selected(bounds(word)))continue;if(seen){length++;yield {text:" ",separator:false};}seen=true;for await(const part of wordText(word)){length+=part.length;yield {text:part,separator:false};}}
                if(options.inlineLinks){let previous:PdfLinkAnnotation|undefined;
                  for await(const linkedWord of records(line[1]!,line[2]!)){if(!selected(bounds(linkedWord)))continue;const current=inlineLinkAt(bounds(linkedWord),options);if(previous!==current){const uri=inlineLinkText(previous);length+=uri.length;yield {text:uri,separator:false};}previous=current;}
                  const uri=inlineLinkText(previous);length+=uri.length;yield {text:uri,separator:false};}
              }
            }
            // Trim in visual order, then reorder each segment independently. Padding
            // is structural; ordinary spaces within a segment stay in its bidi run.
            let length=0,end=0;for await(const part of content()){const kept=part.text.trimEnd().length;if(kept)end=length+kept;length+=part.text.length;}
            async function* trimmed(){let emitted=0;for await(const part of content()){assertOpen();const count=Math.min(part.text.length,end-emitted);if(count>0)yield {text:part.text.slice(0,count),separator:part.separator};emitted+=count;if(emitted>=end)break;}}
            const decoder=new TextDecoder();
            for await(const bytes of streamBidiText(trimmed(),storage,this.primaryLR,false,{...this.options,chunkBytes:2048}))yield decoder.decode(bytes,{stream:true});
            const tail=decoder.decode();if(tail)yield tail;
          }catch(error){wordsFailed=true;throw error;}finally{await wordOrder?.close().catch(error=>{if(!wordsFailed)throw error;});}
        }catch(error){rowFailed=true;throw error;}finally{await row.close().catch(error=>{if(!rowFailed)throw error;});}
      }
    }catch(error){failed=true;throw error;}finally{const results=await Promise.allSettled([cursor.return(),order.close()]);if(!failed)for(const result of results)if(result.status==='rejected')await Promise.reject(result.reason);}
  }
  close(): Promise<void> { this.closed = true; return this.closing ??= this.backing.close(); }
}
