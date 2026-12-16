import { reduceSplashImageRows } from "../render/splash-image-rows.js";
import { readPdfDictionaryValue } from "./stored-dictionary.js";
import { StoredReferenceMembership } from "./stored-reference-membership.js";
import { storeDashArray } from "./stored-dash.js";
import { readStoredRecord } from "./stored-record.js";
import { readStoredCidGlyph } from "../fonts/stored-cid-map.js";
import { appendStoredClip } from "./stored-clips.js";
import { cosBool, cosNumber, cosName, cosArray, cosDict, type PdfCosDict, type PdfCosNode, type PdfCosRef, type PdfCosStream, type PdfStoredPath } from "../ast.js";
import { decodePdfStreamChunks, type PdfStreamDecodeOptions } from "../cos/filter-stream.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import { runRetainedColorProgram, convertRetainedContentColor, renderRetainedShading, resolveRetainedMaskParameters } from "../extract/retained-color.js";
import { PdfRetainedDecodedImage } from "../extract/retained-decoded-image.js";
import type { PdfRetainedImage } from "../extract/retained-images.js";
import type { DecodedDisplayImage } from "../extract/images.js";
import { resolveRetainedFont } from "../fonts/retained.js";
import type { ResolvedPageFont } from "../fonts/resolve.js";
import type { PdfRetainedReader } from "../retained-reader.js";
import { PdfStagingStorage } from "../staging-budget.js";
import { StoredPathWriter, readStoredPath, readStoredPathBlocks } from "./stored-path.js";
import { evaluateTransferMapsSteps, evaluateContentSteps, transformPathSegment, type PdfContentEvaluationOptions, type PdfEvaluationContentSource, type PdfEvaluationOperation, type PdfEvaluationResult, type PdfEvaluationRequest } from "./evaluator.js";
import type { PdfContentEvent } from "./parser.js";
import { parseContentStreamEvents } from "./range-events.js";
import type { ParseContentRangeOptions } from "./range-operator-parser.js";

export interface PdfRetainedEvaluationOptions extends ParseContentRangeOptions, Pick<PdfContentEvaluationOptions, "maxFormDepth"> {
  readonly onWarning?: ((message: string) => void) | undefined;
  /** Conservative resource admission for this traversal; cursor scratch retires
   * when each cursor closes. Path/composite captures and object-reader caches
   * have separate ownership. */
  readonly maxResourceBytes?: number;
  readonly overprint?: boolean | undefined;
  readonly colorProfiles?: import("./icc-color.js").PdfColorProfiles | undefined;
  /** Optional caller-owned image and path backing; remains live while operations are used. */
  readonly imageStorage?: import("../ast.js").PdfPixelStorage;
  /** A returned release callback retires transient cursor reservations. Other
   * resources remain owned by the caller until retained operations are retired. */
  readonly onAllocation?: (bytes: number) => void | (() => void);
  /** Text extraction skips image painting except masks that can paint pattern text. */
  readonly skipImages?: boolean;
  readonly skipGlyphOutlines?: boolean;
  readonly useFreeType?: boolean | undefined;
  /** Emit completed glyph outlines directly for raster replay. */
  readonly glyphsAsPaths?: boolean;
  readonly maxImageBytes?: number;
  /** Raster-only Splash reduction; omit when retaining images for other uses. */
  readonly imageRasterScale?: number;
  readonly maxCachedFonts?: number;
}
/** Event sources own borrowed ranges until the evaluator advances or closes them. */
export interface PdfRetainedContentEvents { readonly events: AsyncIterable<PdfContentEvent> }
export type PdfRetainedEvaluationParameters = Omit<PdfContentEvaluationOptions, "nodes" | "cosDoc" | "onShadingAllocation">;

/** Drive shared evaluation using retained input and caller-backed staging.
 * Paint operations are pulled on demand. With imageStorage, paths and images
 * use caller backing. Composite captures store replayable operation records there. */
export async function* evaluateRetainedContentSteps(document: PdfRetainedReader, content: AsyncIterable<Uint8Array> | Iterable<Uint8Array> | PdfRetainedContentEvents,
  params: PdfRetainedEvaluationParameters, storage: PdfIndexStorage, options: PdfRetainedEvaluationOptions = {}): AsyncGenerator<PdfEvaluationOperation, void, void> {
  const maximum = options.maxResourceBytes ?? Infinity, chunkBytes = options.chunkBytes ?? 4096, maxCachedFonts = options.maxCachedFonts ?? 16;
  if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxResourceBytes");
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 8) throw new RangeError("chunkBytes must be at least 8");
  if (!Number.isSafeInteger(maxCachedFonts) || maxCachedFonts < 0) throw new RangeError("Invalid maxCachedFonts");
  const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
  const { signal } = options;
  let admitted = 0;
  function charge(bytes: number) {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > Math.min(maximum, Number.MAX_SAFE_INTEGER) - admitted) throw new PdfError("E_LIMIT", "PDF evaluation resource byte limit exceeded");
    const release = options.onAllocation?.(bytes); admitted += bytes;
    return () => { admitted -= bytes; release?.(); };
  }
  const identities = new WeakMap<PdfCosStream, PdfCosRef>();
  async function resolve(node: PdfCosNode | undefined, storeRootArray = false, arrayPathPrefix?: readonly string[], storeRootDictionary = false): Promise<PdfCosNode | undefined> {
    charge(64);
    const value = await document.lookup(node, undefined, arrayPathPrefix, storeRootDictionary, storeRootArray ? options.imageStorage : undefined);
    signal?.throwIfAborted();
    if (value?.stream && value.reference && value.value.kind === "dict") {
      charge(128);
      const stream: PdfCosStream = { kind: "stream", dict: value.value, rawBytes: new Uint8Array() };
      identities.set(stream, value.reference); return stream;
    }
    return value?.value;
  }
  function streamContents(stream: PdfCosStream, selection: PdfStreamDecodeOptions = {}): AsyncGenerator<Uint8Array, void, void> {
    const reference = identities.get(stream);
    return reference ? document.objects.decodeStream(reference.objectNumber, reference.generationNumber, selection)
      : decodePdfStreamChunks(stream.dict, async function* () { yield stream.rawBytes; }, { ...selection, chunkBytes, ...(signal ? { signal } : {}) });
  }
  async function* cursor(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
    const release = charge(chunkBytes * 5);
    try { yield* parseContentStreamEvents(chunks, shared, { ...options, chunkBytes, ...(options.imageStorage ? {pathStorage:options.imageStorage} : {}) }); }
    finally { release(); }
  }
  async function decodeImage(image: Pick<PdfRetainedImage, "dict" | "resources" | "contents">,
    fillColor: { r: number; g: number; b: number; alpha: number } | undefined, matrix: import("../ast.js").PdfEvaluatedImage["matrix"]): Promise<DecodedDisplayImage | (Omit<DecodedDisplayImage, "rgba"> & {readonly storedRgba: import("../ast.js").PdfStoredPixels})> {
    const owner = await PdfRetainedDecodedImage.open(document, image, shared, {
      chunkBytes, maxOutputBytes: options.maxImageBytes ?? Infinity, maxStagingBytes: options.maxStagingBytes ?? Infinity,
      onAllocation: charge, fillColor, colorProfiles: options.colorProfiles, ...(signal ? { signal } : {}),
    });
    let failed = false;
    try {
      if (options.imageStorage) {
        let width = owner.width, height = owner.height;
        let rows: AsyncIterable<Uint8Array> = owner.rows();
        const scale = options.imageRasterScale, [a, b, c, d, e, f] = matrix;
        if (!owner.bilevel && scale !== undefined && a > 0 && d > 0 && b === 0 && c === 0) {
          const [originX, originY] = params.origin ?? [0, 0], pageTop = originY + params.height;
          const targetWidth = Math.floor((a + e - originX) * scale) - Math.floor((e - originX) * scale) + 1;
          const targetHeight = Math.floor((pageTop - f) * scale) - Math.floor((pageTop - d - f) * scale) + 1;
          if (targetWidth > 0 && targetHeight > 0 && targetWidth < width && targetHeight < height) {
            charge(targetWidth * 36 + 32);
            rows = reduceSplashImageRows(rows, width, height, targetWidth, targetHeight, signal);
            width = targetWidth; height = targetHeight;
          }
        }
        const storage = options.imageStorage, rgbaLength = width * height * 4;
        const length = owner.bilevel ? Math.ceil(width * height / 8) : rgbaLength;
        const position = storage.allocate(length);
        if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(position + length)) throw new RangeError("Invalid PDF pixel allocation");
        const palette: [number, number] = [0, 0];
        const packed = owner.bilevel ? new Uint8Array(chunkBytes) : undefined;
        if (packed) charge(packed.length + 16);
        let written = 0, consumed = 0, colors = 0, bits = 0, used = 0;
        for await (const row of rows) {
          if (row.length !== width * 4 || row.length > rgbaLength - consumed) throw new PdfError("E_PARSE", "Excess retained image rows");
          consumed += row.length;
          if (packed) {
            for (let at = 0; at < row.length; at += 4) {
              if (at % 65536 === 0) { signal?.throwIfAborted(); if (at) await new Promise<void>(resolve => setTimeout(resolve, 0)); }
              const color = row[at]! * 0x1000000 + row[at + 1]! * 65536 + row[at + 2]! * 256 + row[at + 3]!;
              if (colors === 0) { palette[0] = palette[1] = color; colors = 1; }
              if (color !== palette[0]) {
                if (colors === 1) { palette[1] = color; colors = 2; }
                if (color !== palette[1]) throw new PdfError("E_PARSE", "Unexpected color in bilevel PDF image");
                packed[used] = packed[used]! | (1 << (7 - bits));
              }
              if (++bits === 8) { bits = 0; used++; }
              if (used === packed.length) {
                await storage.write(position + written, packed, signal ? {signal} : undefined);
                written += used; used = 0; packed.fill(0);
              }
            }
          } else {
            for (let offset = 0; offset < row.length; offset += chunkBytes) {
              signal?.throwIfAborted();
              await storage.write(position + written + offset, row.subarray(offset, offset + chunkBytes), signal ? {signal} : undefined);
            }
            written += row.length;
          }
        }
        if (packed && (used || bits)) { if (bits) used++; await storage.write(position + written, packed.subarray(0, used), signal ? {signal} : undefined); written += used; }
        signal?.throwIfAborted();
        if (written !== length || consumed !== rgbaLength) throw new PdfError("E_PARSE", "Incomplete retained image rows");
        return {width,height,bitsPerComponent:owner.bitsPerComponent,colorSpace:owner.color.colorSpace,storedRgba:{storage,position,...(packed ? {palette} : {})}};
      }
      charge(owner.width * owner.height * 4);
      const rgba = new Uint8Array(owner.width * owner.height * 4); let offset = 0;
      for await (const row of owner.rows()) { signal?.throwIfAborted(); rgba.set(row, offset); offset += row.length; }
      if (offset !== rgba.length) throw new PdfError("E_PARSE", "Incomplete retained image rows");
      return { width: owner.width, height: owner.height, bitsPerComponent: owner.bitsPerComponent, colorSpace: owner.color.colorSpace, rgba };
    } catch (error) { failed = true; throw error; }
    finally { await owner.close().catch(error => { if (!failed) throw error; }); }
  }
  const input = "events" in content ? (async function* () { yield* content.events; })() : cursor(content);
  const work = evaluateContentSteps({...params,colorProfiles:options.colorProfiles,overprint:options.overprint,maxFormDepth:options.maxFormDepth ?? params.maxFormDepth,geometryStorage:options.imageStorage ?? options.pathStorage,geometrySignal:options.signal,skipImages:options.skipImages,skipGlyphOutlines:options.skipGlyphOutlines,useFreeType:options.useFreeType,onWarning:options.onWarning,glyphsAsPaths:options.glyphsAsPaths});
  const nested = new Map<PdfEvaluationContentSource, AsyncGenerator<PdfContentEvent, void, void>>();
  const fonts: { resources: PdfCosDict | undefined; name: string; font: ResolvedPageFont | undefined }[] = [];
  // Fonts use their own admitted 64 KiB window, independent of content tokens.
  const fontOptions = { maxStagingBytes: options.maxStagingBytes ?? Infinity, onAllocation: charge, ...(signal ? { signal } : {}) };
  const resourceOptions = { ...fontOptions, colorProfiles: options.colorProfiles, onWarning: options.onWarning, chunkBytes };
  const memberships = new StoredReferenceMembership(shared, signal, charge);
  // Share the same 128 descriptors across font runs. Weak font identities avoid
  // keeping evicted font programs alive; outlines remain in caller backing.
  const glyphs = new Map<string, PdfStoredPath>();
  const glyphOwners = new WeakMap<Extract<PdfEvaluationRequest, { kind: "truetype-path" }>['font'], number>();
  let nextGlyphOwner = 0;
  // Each request finishes its writer before the next request borrows scratch.
  const pathScratch = new Uint8Array(4096);
  let failed = false;
  try {
    let step = work.next(), requests = 0, yieldedAt = -Infinity, yieldedAfter = 0;
    while (!step.done) {
      if (++requests % 256 === 0 && (requests - yieldedAfter >= 4096 || performance.now() - yieldedAt >= 8)) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        yieldedAt = performance.now(); yieldedAfter = requests;
      }
      signal?.throwIfAborted();
      const request = step.value; let reply: PdfEvaluationResult;
      switch (request.kind) {
        case "frame-push": await request.stack.push(request.frame); break;
        case "frame-pop": reply={kind:"frame",value:await request.stack.pop()}; break;
        case "capture-append": await request.writer.append(request.operation); break;
        case "append-clip": reply = await appendStoredClip(request.storage,request.previous,request.clip,signal); break;
        case "path-append": if(request.storedSegments)for await(const segment of readStoredPath(request.storedSegments,signal))await request.writer.append(segment); for (const segment of request.segments) { signal?.throwIfAborted(); await request.writer.append(segment); } break;
        case "path-finish": reply = await request.writer.finish(); break;
        case "transform-path": {
          const writer = new StoredPathWriter(request.path.storage, signal, pathScratch);
          let last: import("../ast.js").PdfPathSegment | undefined;
          for await (const block of readStoredPathBlocks(request.path, signal)) for (const segment of block) {
            for (const transformed of transformPathSegment(segment, request.matrix)) {
              const pending = writer.append(transformed); if (pending) await pending;
              last = transformed;
            }
          }
          if (request.close && last && last.kind !== "close" && last.kind !== "rect") await writer.append({kind:"close"});
          reply = await writer.finish(); break;
        }
        case "node": {
          const source = request.source;
          let selected = source ? nested.get(source) : input;
          if (!selected) { selected = cursor(streamContents(source!.stream)); nested.set(source!, selected); }
          const next = await selected.next();
          if (next.done && source) nested.delete(source);
          reply = next.done ? undefined : next.value;
          break;
        }
        case "close-content": {
          const selected = nested.get(request.source); nested.delete(request.source);
          await selected?.return(); break;
        }
        case "resolve": case "catalog": reply = { kind: "resolved", node: await resolve(request.kind === "catalog" ? document.crossReference.rootRef : request.node, request.kind === "resolve" && request.storeRootArray, request.kind === "resolve" ? request.arrayPathPrefix : undefined, request.kind === "resolve" && request.storeRootDictionary) }; break;
        case "dash-array": {
          reply = { kind: "dash-array", value: await storeDashArray(request.array, request.storage, request.resolveReferences ? resolve : async node => node, signal) }; break;
        }
        case "dictionary-value": reply = {kind: "resolved", node: await readPdfDictionaryValue(request.dict, request.key, signal, request.preserveDeferred ? {preserveDeferred:true} : {})}; break;
        case "array-reference": reply = { kind: "resolved", node: cosBool(await memberships.has(request.items, request.objectNumber)) }; break;
        case "array-item": {
          const record = await readStoredRecord<PdfCosNode>(request.items.storage, request.position, signal);
          reply = { kind: "resolved", node: cosArray([cosNumber(record.next), record.value]) }; break;
        }
        case "string-bytes": {
          const bytes = await request.value.storage.read(request.value.position + request.offset, request.length, signal ? { signal } : undefined);
          signal?.throwIfAborted();
          reply = { kind: "resolved", node: { kind: "string", bytes: bytes.slice() } }; break;
        }
        case "font-width": {const value=await request.widths.get(request.code);reply={kind:"resolved",node:value===undefined?undefined:cosNumber(value)};break;}
        case "font-unicode": {const value=await request.lookup(request.code);reply={kind:"resolved",node:value===undefined?undefined:cosName(value)};break;}
        case "cmap-lookup": {const value=await request.map.lookup(request.code);reply={kind:"resolved",node:typeof value==="number"?cosNumber(value):typeof value==="string"?cosName(value):undefined};break;}
        case "cmap-character": {const value=await request.map.readCharCode(request.bytes,request.offset);reply={kind:"resolved",node:cosArray([cosNumber(value.charcode),cosNumber(value.length)])};break;}
        case "truetype-number": reply={kind:"resolved",node:cosNumber(request.operation==="id"?await request.font.getGlyphId(request.code):await request.font.getAdvanceWidthUnits(request.code))};break;
        case "truetype-path": {
          let owner = glyphOwners.get(request.font);
          if (owner === undefined) { owner = nextGlyphOwner++; glyphOwners.set(request.font, owner); }
          const key = `${owner}:${request.glyphId}`;
          const cached = glyphs.get(key);
          if (cached?.storage === request.storage) { reply = cached; break; }
          charge(192);
          const writer = new StoredPathWriter(request.storage, signal, pathScratch);
          for await (const segment of (request.font.storedSegments?.(request.glyphId, request.storage, signal) ?? request.font.glyphSegments(request.glyphId))) await writer.append(segment);
          reply = await writer.finish();
          if (glyphs.size === 128) glyphs.delete(glyphs.keys().next().value!);
          glyphs.set(key, reply);
          break;
        }
        case "cid-gid": reply={kind:"resolved",node:cosNumber(await readStoredCidGlyph(request.map,request.code,signal))};break;
        case "font": {
          const index = fonts.findIndex(entry => entry.resources === request.resources && entry.name === request.name);
          if (index >= 0) { const entry = fonts.splice(index, 1)[0]!; fonts.push(entry); reply = entry.font; }
          else {
            reply = await resolveRetainedFont(document, shared, request.resources, request.name, {...fontOptions,...((options.imageStorage??options.pathStorage)?{resourceStorage:options.imageStorage??options.pathStorage}:{})});
            if (maxCachedFonts) { charge(128); if (fonts.length >= maxCachedFonts) fonts.shift(); fonts.push({ resources: request.resources, name: request.name, font: reply }); }
          }
          break;
        }
        case "color": reply = { kind: "color", value: await convertRetainedContentColor(document, undefined, request.name, request.components, request.resources, shared, resourceOptions) }; break;
        case "transfer-functions": reply = { kind: "transfer-functions", value: await runRetainedColorProgram(document, shared, resourceOptions, evaluateTransferMapsSteps(request.functions)) }; break;
        case "mask-parameters": reply = { kind: "mask-parameters", value: await resolveRetainedMaskParameters(document, request.mask, request.form, request.resources, shared, resourceOptions) }; break;
        case "shading": {
          let image = await renderRetainedShading(document, request.stream ? identities.get(request.stream) ?? request.stream : request.dict, request, shared, resourceOptions);
          if (image?.decodedRgba && options.imageStorage) {
            // Captured masks reuse this descriptor instead of serializing the
            // same RGBA surface into every tile's operation record.
            const { decodedRgba: bytes, ...metadata } = image;
            const storage = options.imageStorage;
            const position = storage.allocate(bytes.length);
            for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
              signal?.throwIfAborted();
              await storage.write(position + offset, bytes.subarray(offset, offset + chunkBytes), signal ? { signal } : undefined);
            }
            image = { ...metadata, storedRgba: { storage, position } };
          }
          reply = { kind: "shading", image }; break;
        }
        case "image": reply = { kind: "decoded-image", image: await decodeImage({ dict: request.stream.dict, resources: request.resources ?? cosDict(),
          contents: selected => streamContents(request.stream, { raw: selected?.raw ?? false, stopBeforeImageCodec: selected?.native ?? false }) }, request.fillColor, request.matrix) }; break;
        case "inline-image": {
          const data = request.data;
          const raw = async function* () {
            if (data instanceof Uint8Array) { for (let offset = 0; offset < data.length; offset += chunkBytes) yield data.subarray(offset, offset + chunkBytes); }
            else yield* data.source.stream(data.start, data.end - data.start, signal);
          };
          reply = { kind: "decoded-image", image: await decodeImage({ dict: request.dict, resources: request.resources ?? cosDict(),
            contents: selected => decodePdfStreamChunks(request.dict, raw, { chunkBytes, raw: selected?.raw ?? false, stopBeforeImageCodec: selected?.native ?? false, ...(signal ? { signal } : {}) }) }, request.fillColor, request.matrix) };
          break;
        }
        case "paint": yield request; break;
      }
      step = work.next(reply);
    }
  } catch (error) { failed = true; throw error; }
  finally {
    let cleanupFailure: { error: unknown } | undefined;
    try { work.return(); } catch (error) { cleanupFailure = { error }; }
    for (const selected of [...nested.values(), input]) {
      try { await selected.return(); } catch (error) { cleanupFailure ??= { error }; }
    }
    try { await memberships.close(); } catch (error) { cleanupFailure ??= { error }; }
    if (!failed && cleanupFailure) await Promise.reject(cleanupFailure.error);
  }
}
