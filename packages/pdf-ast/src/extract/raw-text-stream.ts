import { inlineLinkAt, inlineLinkText } from "./inline-links.js";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { streamBidiText } from "./bidi-text-stream.js";
import { glyphText, sameReplacement } from "./stored-text-glyphs.js";
import type { PdfPlacedGlyph, PdfLinkAnnotation } from "../ast.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import { PdfFileSource } from "../source.js";
import { PdfStagingStorage } from "../staging-budget.js";
import { PdfTextAccentNormalizer, textDirection, sameTextLine, textWordBreak, mergeBBox, textGlyphVisible } from "./text-glyphs.js";
import type { ExtractTextOptions } from "./text.js";

export interface PdfRawTextOptions extends Omit<ExtractTextOptions, "mode"> {
  /** Keep words whose bounding-box center is inside this page-space rectangle. */
  readonly crop?: readonly [number, number, number, number];
  readonly chunkBytes?: number;
  readonly maxStagingBytes?: number;
  /** Fixed formatter scratch, including default caches only without shared storage
   * accounting; input glyphs remain owned by their producer. */
  readonly maxWorkingBytes?: number;
  readonly onAllocation?: (bytes: number) => void;
  readonly signal?: AbortSignal;
}
interface Line { baseline: number; left: number; fontSize: number; prefix: string; first: number }
function paragraph(line: Line): boolean {
  return !(line.fontSize >= 15) && !line.prefix.startsWith("•")
    && !((line.prefix.startsWith("-") || line.prefix.startsWith("*")) && (line.prefix[1] === " " || line.prefix[1] === "\t"));
}
/** Preserve raw-mode formatting while staging one line at a time on caller
 * storage. Final line geometry decides hyphen rejoining, so no line text
 * is retained in memory while its geometry is still being accumulated. Bidi
 * formatting consumes explicit word boundaries before line staging, preserving
 * spaces inside ActualText and content order between independently painted words. */
export async function* streamRawTextChunks(glyphs: AsyncIterable<PdfPlacedGlyph> | Iterable<PdfPlacedGlyph>,
  storage: PdfIndexStorage, options: PdfRawTextOptions = {}): AsyncGenerator<Uint8Array, void, void> {
  const chunkBytes = options.chunkBytes ?? 4096, maximum = options.maxWorkingBytes ?? Infinity;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 8) throw new RangeError("chunkBytes must be at least 8");
  if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxWorkingBytes");
  // Shared storage admits its buffers and cache pages separately.
  const scratch = ((storage.memoryBudget ? 0 : 2 * defaultStorageCacheBytes) + chunkBytes * 8 + 4096) * (options.crop || options.inlineLinks ? 2 : 1);
  if (!Number.isSafeInteger(scratch) || scratch > maximum) throw new PdfError("E_LIMIT", "PDF raw text working byte limit exceeded");
  options.signal?.throwIfAborted(); options.onAllocation?.(scratch);
  const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
  const signal = options.signal ?? new AbortController().signal;
  const input = (async function* () {
    let replacement: PdfPlacedGlyph | undefined, admittedStored = false, turns = 0;
    const accents = new PdfTextAccentNormalizer();
    async function* normalized(g: PdfPlacedGlyph) {
      let unicode = g.actualText ?? g.unicode;
      if (g.actualText === undefined && g.storedActualText) {
        unicode = "";
        // Two code units distinguish empty/single-space replacements without
        // collecting a complete replacement. Encoding uses the source below.
        for await (const part of glyphText(g, signal)) { unicode += part.slice(0, 2 - unicode.length); if (unicode.length === 2) break; }
      }
      const value = { ...g, unicode };
      if (unicode.length && textGlyphVisible(value, options)) yield accents.push(value);
    }
    const upstream = Symbol.asyncIterator in glyphs ? glyphs[Symbol.asyncIterator]() : glyphs[Symbol.iterator]();
    let failed = false;
    try {
      while (true) {
        if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        options.signal?.throwIfAborted();
        const next = await upstream.next(); if (next.done) break;
        const input = next.value;
        if (!admittedStored && input.actualText === undefined && input.storedActualText) {
          if (!Number.isSafeInteger(scratch + 49152) || scratch + 49152 > maximum) throw new PdfError("E_LIMIT", "PDF raw text working byte limit exceeded");
          options.onAllocation?.(49152); admittedStored = true;
        }
        const g: PdfPlacedGlyph = { ...input, bbox: [...input.bbox], matrix: [...input.matrix],
          ...(input.clipRect ? { clipRect: [...input.clipRect] } : {}),
          ...(input.storedActualText ? { storedActualText: { ...input.storedActualText } } : {}) };
        if (replacement && replacement.mcid === g.mcid && await sameReplacement(replacement, g, signal)) {
          replacement = { ...replacement, bbox: mergeBBox(replacement.bbox, g.bbox), advanceWidth: replacement.advanceWidth + g.advanceWidth };
        } else {
          if (replacement) yield* normalized(replacement);
          replacement = undefined;
          if (g.actualText !== undefined || g.storedActualText) replacement = g;
          else yield* normalized(g);
        }
      }
      if (replacement) yield* normalized(replacement);
    } catch (error) { failed = true; throw error; }
    finally { try { await upstream.return?.(); } catch (error) { if (!failed) await Promise.reject(error); } }
  })();
  const encoder = new TextEncoder();
  function* tokens(text: string, offset = 0, limit = text.length, separator = false): Generator<{ text: string; separator: boolean }, void, void> {
    while (offset < limit) {
      let end = Math.min(limit, offset + Math.floor(chunkBytes / 3));
      if (end < limit && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff
        && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--;
      yield { text: text.slice(offset, end), separator }; offset = end;
    }
  }
  function* emit(chunk: Uint8Array): Generator<Uint8Array, void, void> {
    options.signal?.throwIfAborted(); yield chunk;
  }
  let pending: PdfPlacedGlyph | undefined, exhausted = false, previous: Line | undefined, tail: Uint8Array | undefined;
  let failed = false, emitted = false, blockBoundary = false;
  let pendingLink: PdfLinkAnnotation | undefined;
  try {
    while (!exhausted || pending) {
      options.signal?.throwIfAborted();
      if (!pending) { const next = await input.next(); if (next.done) break; pending = next.value; }
      const reference = pending;
      const line: Line = { baseline: reference.baselineY, left: Infinity, fontSize: 12, prefix: "", first: -1 };
      let originalWords = 0;
      let firstLink: PdfLinkAnnotation | undefined, lastLink: PdfLinkAnnotation | undefined;
      let previousGlyph = reference;
      async function* chunks() {
        let wordPrevious: PdfPlacedGlyph | undefined, hasWords = false, prefixStarted = false, highSurrogate = "";
        function* text(value: string, separator = false) {
          if (line.first < 0 && value.length) line.first = value.charCodeAt(0);
          if (line.prefix.length < 2) {
            const part = prefixStarted ? value : value.trimStart();
            if (part.length) { prefixStarted = true; line.prefix += part.slice(0, 2 - line.prefix.length); }
          }
          let start = 0, end = value.length;
          if (highSurrogate && value.length) {
            const first = value.charCodeAt(0);
            if (first >= 0xdc00 && first <= 0xdfff) { yield* tokens(highSurrogate + value[0]!); start = 1; }
            else yield* tokens(highSurrogate);
            highSurrogate = "";
          }
          if (end > start && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) {
            highSurrogate = value[end - 1]!; end--;
          }
          yield* tokens(value, start, end, separator);
        }
        while (pending) {
          options.signal?.throwIfAborted(); const glyph = pending; pending = undefined;
          if (glyph.unicode === " " || glyph.unicode === "\t") wordPrevious = undefined;
          else {
            if (wordPrevious) {
              if (textWordBreak(wordPrevious, glyph, true, options.wordBreakThreshold)) wordPrevious = undefined;
            }
            if (!wordPrevious) {
              originalWords++;
              if (hasWords) yield* text(" ", true);
              else { line.fontSize = glyph.fontSize; hasWords = true; }
            }
            line.left = Math.min(line.left, glyph.bbox[0]);
            for await (const part of glyphText(glyph, signal)) yield* text(part); wordPrevious = glyph;
          }
          if (glyph.unicode !== " " && glyph.unicode !== "\t") previousGlyph = glyph;
          const next = await input.next();
          if (next.done) { exhausted = true; break; }
          pending = next.value;
          if (!sameTextLine(textDirection(pending).diagonal ? previousGlyph : reference, pending, true, options.preserveMirroredOrder, options.wordBreakThreshold)
            || !sameTextLine(previousGlyph, pending, true, options.preserveMirroredOrder, options.wordBreakThreshold)) break;
        }
        if (highSurrogate) yield* tokens(highSurrogate);
      }
      async function* croppedChunks(): AsyncGenerator<Uint8Array, void, void> {
        let selectedWords = 0, prefixStarted = false;
        function observe(value: string) {
          if (line.prefix.length < 2) {
            const part = prefixStarted ? value : value.trimStart();
            if (part.length) { prefixStarted = true; line.prefix += part.slice(0, 2 - line.prefix.length); }
          }
        }
        function sameLine(glyph: PdfPlacedGlyph) {
          return sameTextLine(textDirection(glyph).diagonal ? previousGlyph : reference, glyph, true, options.preserveMirroredOrder, options.wordBreakThreshold)
            && sameTextLine(previousGlyph, glyph, true, options.preserveMirroredOrder, options.wordBreakThreshold);
        }
        async function advance() { const next = await input.next(); pending = next.done ? undefined : next.value; if (next.done) exhausted = true; }
        while (pending && sameLine(pending)) {
          options.signal?.throwIfAborted();
          if (pending.unicode === " " || pending.unicode === "\t") { await advance(); continue; }
          const first = pending, bounds: [number, number, number, number] = [...first.bbox]; let firstCharacter = -1;
          if (originalWords++) observe(" "); else line.fontSize = first.fontSize;
          async function* word() {
            let previous: PdfPlacedGlyph | undefined, high = "";
            while (pending && sameLine(pending) && pending.unicode !== " " && pending.unicode !== "\t") {
              const glyph = pending;
              if (previous && textWordBreak(previous, glyph, true, options.wordBreakThreshold)) break;
              line.left = Math.min(line.left, glyph.bbox[0]);
              bounds[0] = Math.min(bounds[0]!, glyph.bbox[0]); bounds[1] = Math.min(bounds[1]!, glyph.bbox[1]);
              bounds[2] = Math.max(bounds[2]!, glyph.bbox[2]); bounds[3] = Math.max(bounds[3]!, glyph.bbox[3]);
              for await (const part of glyphText(glyph, signal)) {
                observe(part);
                if (firstCharacter < 0 && part.length) firstCharacter = part.charCodeAt(0);
                let value = high + part; high = "";
                const last = value.charCodeAt(value.length - 1);
                if (last >= 0xd800 && last <= 0xdbff) { high = value.at(-1)!; value = value.slice(0, -1); }
                yield* tokens(value);
              }
              previous = glyph; previousGlyph = glyph; await advance();
            }
            if (high) yield* tokens(high);
          }
          const source = await PdfFileSource.fromStream(shared.fs, shared.directory, streamBidiText(word(), shared, true, true, options), { ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}),
            chunkBytes, maxInputBytes: options.maxStagingBytes ?? Infinity,
            ...(options.signal ? { signal: options.signal } : {}),
          });
          let wordFailed = false;
          try {
            const x = (bounds[0]! + bounds[2]!) / 2, y = (bounds[1]! + bounds[3]!) / 2, crop = options.crop;
            if (!crop || x >= crop[0] && y >= crop[1] && x <= crop[2] && y <= crop[3]) {
              const link = inlineLinkAt(bounds, options);
              if (selectedWords++) {
                if (lastLink !== link) for (const part of tokens(inlineLinkText(lastLink))) yield encoder.encode(part.text);
                yield encoder.encode(" ");
              } else { line.first = firstCharacter; firstLink = link; }
              lastLink = link;
              yield* source.stream(0, source.size, options.signal);
            }
          } catch (error) { wordFailed = true; throw error; }
          finally { await source.close().catch(error => { if (!wordFailed) throw error; }); }
        }
      }
      const source = await PdfFileSource.fromStream(shared.fs, shared.directory, options.crop || options.inlineLinks ? croppedChunks() : streamBidiText(chunks(), shared, true, true, options), { ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}),
        chunkBytes, maxInputBytes: options.maxStagingBytes ?? Infinity,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      let lineFailed = false;
      try {
        if (!originalWords) continue;
        const gap = previous ? previous.baseline - line.baseline : 0;
        const sameBlock = previous && paragraph(previous) && paragraph(line) && gap > 0 && gap <= previous.fontSize * 1.9
          && Math.abs(line.left - previous.left) < previous.fontSize * 5;
        if (previous && !sameBlock) blockBoundary = true;
        previous = line;
        if (!source.size) continue;
        if (emitted) {
          const rejoin = !blockBoundary && (options.rejoinHyphens ?? true) === true && tail?.[0] === 45 && line.first >= 97 && line.first <= 122;
          if (!rejoin && tail) yield* emit(tail);
          if (pendingLink !== firstLink) for (const part of tokens(inlineLinkText(pendingLink))) yield* emit(encoder.encode(part.text));
          if (!rejoin) yield* emit(encoder.encode("\n"));
          tail = undefined;
        }
        blockBoundary = false; emitted = true; pendingLink = lastLink;
        for await (const chunk of source.stream(0, source.size, options.signal)) {
          const last = new Uint8Array([chunk[chunk.length - 1]!]);
          if (tail) yield* emit(tail);
          if (chunk.length > 1) yield* emit(chunk.subarray(0, chunk.length - 1));
          tail = last;
        }
      } catch (error) { lineFailed = true; throw error; }
      finally { await source.close().catch(error => { if (!lineFailed) throw error; }); }
    }
    if (tail) yield* emit(tail);
    for (const part of tokens(inlineLinkText(pendingLink))) yield* emit(encoder.encode(part.text));
  } catch (error) { failed = true; throw error; }
  finally { await input.return().catch(error => { if (!failed) throw error; }); }
}
