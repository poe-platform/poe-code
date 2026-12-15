import { readPdfDictionaryEntries, readPdfDictionaryValue } from "../content/stored-dictionary.js";
import { cosArray, cosNumber, dictGet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { multiplyMatrices } from "../content/evaluator.js";
import { PdfOperandStack } from "../content/operand-stack.js";
import { parseContentRangeOperators } from "../content/range-operator-parser.js";
import { decodePdfStreamChunks } from "../cos/filter-stream.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import type { PdfRetainedDocument, PdfRetainedValue } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { extractDecodeParms } from "../cos/filters.js";
import { resolveRetainedImageColor } from "./retained-color.js";
import { lzwImageSize } from "./lzw-image-size.js";

type Matrix = [number, number, number, number, number, number];
export interface PdfImageSelection { readonly firstPage?: number; readonly lastPage?: number; readonly separateMasks?: boolean; readonly separateSoftMasks?: boolean }
/** A lazy occurrence. Consume its payload before advancing the image iterator.
 * Neither decoded pixels nor encoded image bytes are retained by the occurrence. */
export interface PdfRetainedImage {
  readonly pageNumber: number;
  readonly imageIndex: number;
  readonly dict: PdfCosDict;
  readonly resources: PdfCosDict;
  readonly matrix: Readonly<Matrix>;
  readonly reference?: PdfCosRef;
  readonly softMaskOf?: PdfCosRef;
  readonly maskOf?: PdfCosRef;
  readonly inline: boolean;
  /** Encoded listing size; inline LZW counts only bytes consumed by the image rows. */
  readonly byteLength: number;
  contents(options?: { native?: boolean; raw?: boolean }): AsyncGenerator<Uint8Array, void, void>;
}

export async function* walkRetainedImages(document: PdfRetainedDocument, storage: PdfIndexStorage, options: PdfImageSelection & {
  maxDepth: number; maxStagingBytes?: number; chunkBytes?: number; maxDecodedBytes?: number; signal?: AbortSignal;
}): AsyncGenerator<PdfRetainedImage, void, void> {
  const first = options.firstPage ?? 1; const last = options.lastPage ?? Infinity;
  if (!Number.isSafeInteger(first) || first < 1 || (last !== Infinity && (!Number.isSafeInteger(last) || last < first))) throw new RangeError("Invalid PDF image page range");
  const chunkBytes = Math.max(8, options.chunkBytes ?? 4096);
  const maximum = options.maxStagingBytes ?? Infinity;
  const decodeOptions = { chunkBytes, ...(options.maxDecodedBytes === undefined ? {} : { maxDecodedBytes: options.maxDecodedBytes }), ...(options.signal ? { signal: options.signal } : {}) };
  let imageIndex = 0; let stagedBytes = 0;
  let work = 0;
  async function checkpoint() {
    options.signal?.throwIfAborted();
    // Yield every 64 traversal visits, including empty streams and dictionaries.
    // Per-stream parser checkpoints reset on each repeated Form invocation.
    if (++work % 64 === 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      options.signal?.throwIfAborted();
    }
  }
  async function dictionary(node: PdfCosNode | undefined, resourceKey?: string) {
    const value = await document.lookup(node, undefined, resourceKey ? resourceKey === "Resources" ? [resourceKey] : ["Resources", resourceKey] : undefined);
    return value?.value.kind === "dict" && !value.stream ? value.value : undefined;
  }
  async function number(node: PdfCosNode | undefined, fallback: number) {
    const value = (await document.lookup(node))?.value;
    return value?.kind === "number" ? value.value : fallback;
  }
  for await (const page of document.pages()) {
    await checkpoint();
    if (page.index + 1 < first) continue;
    if (page.index + 1 > last) break;
    const resources = (await page.attributes()).resources;
    async function* occurrence(dict: PdfCosDict, activeResources: PdfCosDict, matrix: Matrix, length: number,
      read: (native: boolean, raw: boolean) => AsyncIterable<Uint8Array>, reference?: PdfCosRef, inline = false, softMaskOf?: PdfCosRef, maskOf?: PdfCosRef): AsyncGenerator<PdfRetainedImage, void, void> {
      let alive = true;
      function check() { options.signal?.throwIfAborted(); if (!alive) throw new PdfError("E_CAPABILITY", "PDF image occurrence expired"); }
      try {
        yield { pageNumber: page.index + 1, imageIndex: imageIndex++, dict, resources: activeResources, matrix: [...matrix], byteLength: length, inline,
          ...(reference ? { reference } : {}), ...(softMaskOf ? { softMaskOf } : {}), ...(maskOf ? { maskOf } : {}),
          async *contents(selection = {}) {
            check();
            for await (const chunk of read(selection.native ?? false, selection.raw ?? false)) { check(); yield chunk; }
          },
        };
      } finally { alive = false; }
    }
    async function* image(value: PdfRetainedValue, activeResources: PdfCosDict, matrix: Matrix): AsyncGenerator<PdfRetainedImage, void, void> {
      if (value.value.kind !== "dict" || !value.stream || !value.reference) return;
      const ref = value.reference;
      yield* occurrence(value.value, activeResources, matrix, value.stream.end - value.stream.start,
        (native, raw) => document.objects.decodeStream(ref.objectNumber, ref.generationNumber, { stopBeforeImageCodec: native, raw }), ref);
      if (options.separateMasks || options.separateSoftMasks) {
        const softMask = await document.lookup(await readPdfDictionaryValue(value.value, "SMask", options.signal));
        const mask = softMask?.stream ? softMask : options.separateMasks ? await document.lookup(await readPdfDictionaryValue(value.value, "Mask", options.signal)) : undefined;
        if (mask?.value.kind === "dict" && mask.stream && mask.reference) {
          const maskRef = mask.reference;
          yield* occurrence(mask.value, activeResources, matrix, mask.stream.end - mask.stream.start,
            (native, raw) => document.objects.decodeStream(maskRef.objectNumber, maskRef.generationNumber, { stopBeforeImageCodec: native, raw }), maskRef, false, mask === softMask ? ref : undefined, mask === softMask ? undefined : ref);
        }
      }
    }
    async function* content(input: AsyncIterable<Uint8Array>, activeResources: PdfCosDict, initial: Matrix,
      active: Set<number>, depth: number): AsyncGenerator<PdfRetainedImage, void, void> {
      await checkpoint();
      if (depth > options.maxDepth) throw new PdfError("E_LIMIT", "PDF image form depth limit exceeded");
      const source = await PdfFileSource.fromStream(storage.fs, storage.directory, input, { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}),
        ...decodeOptions, maxInputBytes: Math.max(0, maximum - stagedBytes),
      });
      stagedBytes += source.size;
      const stack = new PdfOperandStack(storage, { chunkBytes, maxStagingBytes: maximum,
        maxNodes: 7, maxDepth: 2, maxTokenBytes: 256, ...(options.signal ? { signal: options.signal } : {}) });
      let matrix: Matrix = [...initial]; let failed = false;
      try {
        for await (const op of parseContentRangeOperators(source, storage, { ...decodeOptions, maxStagingBytes: maximum })) {
          if (op.operator === "q") await stack.push(cosArray(matrix.map(n => cosNumber(n))));
          else if (op.operator === "Q") {
            const saved = await stack.pop();
            if (saved?.kind === "array") matrix = saved.items.map(n => n.kind === "number" ? n.value : 0) as Matrix;
          } else if (op.operator === "cm" && op.operands.length >= 6) {
            const transform = op.operands.slice(0, 6).map(n => n.kind === "number" ? n.value : 0) as Matrix;
            matrix = multiplyMatrices(transform, matrix);
          } else if (op.inlineImage) {
            const { dict, start, end } = op.inlineImage;
            let byteLength = end - start;
            const filter = dictGet(dict, "Filter") ?? dictGet(dict, "F");
            const onlyFilter = filter?.kind === "array" && filter.items.length === 1 ? filter.items[0] : filter;
            if (onlyFilter?.kind === "name" && (onlyFilter.decoded === "LZW" || onlyFilter.decoded === "LZWDecode")) {
              const width = Math.max(1, Math.round(await number(dictGet(dict, "Width") ?? dictGet(dict, "W"), 1)));
              const height = Math.max(1, Math.round(await number(dictGet(dict, "Height") ?? dictGet(dict, "H"), 1)));
              const mask = dictGet(dict, "ImageMask") ?? dictGet(dict, "IM");
              const stencil = mask?.kind === "boolean" && mask.value;
              const bits = await number(dictGet(dict, "BitsPerComponent") ?? dictGet(dict, "BPC"), stencil ? 1 : 8);
              const components = stencil ? 1 : (await resolveRetainedImageColor(document, dictGet(dict, "ColorSpace") ?? dictGet(dict, "CS"), activeResources, storage, decodeOptions)).components;
              const parms = dictGet(dict, "DecodeParms") ?? dictGet(dict, "DP");
              const parameter = parms?.kind === "array" ? parms.items[0] : parms;
              const size = lzwImageSize(height * Math.ceil(width * components * bits / 8), parameter?.kind === "dict" ? extractDecodeParms(parameter) : undefined);
              let step = size.next();
              scan: for await (const chunk of source.stream(start, end - start, options.signal)) {
                for (const byte of chunk) {
                  if (step.done) break scan;
                  step = size.next(byte);
                }
              }
              while (!step.done) step = size.next(undefined);
              byteLength = step.value;
            }
            yield* occurrence(dict, activeResources, matrix, byteLength,
              (native, raw) => decodePdfStreamChunks(dict, () => source.stream(start, end - start, options.signal), { ...decodeOptions, stopBeforeImageCodec: native, raw }), undefined, true);
          } else if (op.operator === "Do" || op.operator === "gs") {
            const name = op.operands[0]; if (name?.kind !== "name") continue;
            const category = op.operator === "gs" ? "ExtGState" : "XObject";
            const objects = await dictionary(dictGet(activeResources, category), category);
            let target = await document.lookup(objects ? await readPdfDictionaryValue(objects, name.decoded, options.signal) : undefined);
            if (op.operator === "gs") {
              const mask = await dictionary(target?.value.kind === "dict" ? await readPdfDictionaryValue(target.value, "SMask", options.signal) : undefined);
              target = await document.lookup(mask ? await readPdfDictionaryValue(mask, "G", options.signal) : undefined);
            }
            if (target?.value.kind !== "dict" || !target.stream || !target.reference) {
              if (op.operator === "Do") throw new PdfError("E_PARSE", `Cannot resolve XObject '${name.decoded}' on page ${page.index + 1} to an indirect stream`);
              continue;
            }
            const subtype = (await document.lookup(dictGet(target.value, "Subtype")))?.value;
            if (subtype?.kind !== "name") continue;
            const ref = target.reference;
            if (subtype.decoded === "Image" && op.operator === "Do") {
              yield* image(target, activeResources, matrix);
            } else if (subtype.decoded === "Form" && !active.has(ref.objectNumber)) {
              const formMatrix = (await document.lookup(dictGet(target.value, "Matrix")))?.value;
              let transform: Matrix = [...matrix];
              if (formMatrix?.kind === "array" && formMatrix.items.length >= 6) {
                const values: Matrix = [1, 0, 0, 1, 0, 0];
                for (let i = 0; i < 6; i++) values[i] = await number(formMatrix.items[i], values[i]!);
                transform = multiplyMatrices(values, matrix);
              }
              active.add(ref.objectNumber);
              try {
                yield* content(document.objects.decodeStream(ref.objectNumber, ref.generationNumber),
                  await dictionary(dictGet(target.value, "Resources"), "Resources") ?? activeResources, transform, active, depth + 1);
              } finally { active.delete(ref.objectNumber); }
            }
          }
        }
      } catch (error) { failed = true; throw error; }
      finally {
        const results = await Promise.allSettled([stack.close(), source.close()]); stagedBytes -= source.size;
        if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
      }
    }
    const identity: Matrix = [1, 0, 0, 1, 0, 0];
    async function* auxiliary(node: PdfCosNode | undefined, inherited: PdfCosDict, depth = 0): AsyncGenerator<PdfRetainedImage, void, void> {
      await checkpoint();
      if (depth > options.maxDepth) throw new PdfError("E_LIMIT", "PDF image appearance depth limit exceeded");
      const value = await document.lookup(node);
      if (value?.value.kind !== "dict") return;
      if (value.stream && value.reference) {
        yield* content(document.objects.decodeStream(value.reference.objectNumber, value.reference.generationNumber),
          await dictionary(dictGet(value.value, "Resources"), "Resources") ?? inherited, identity, new Set([value.reference.objectNumber]), 0);
      } else for (const entry of value.value.entries) yield* auxiliary(entry.value, inherited, depth + 1);
    }
    yield* content(page.streamContents(), resources, identity, new Set(), 0);
    const patterns = await dictionary(dictGet(resources, "Pattern"), "Pattern");
    if (patterns) for await (const entry of readPdfDictionaryEntries(patterns, options.signal)) yield* auxiliary(entry.value, resources);
    const fonts = await dictionary(dictGet(resources, "Font"), "Font");
    if (fonts) for await (const entry of readPdfDictionaryEntries(fonts, options.signal)) {
      await checkpoint();
      const font = await dictionary(entry.value); if (!font) continue;
      const subtype = (await document.lookup(dictGet(font, "Subtype")))?.value;
      if (subtype?.kind !== "name" || subtype.decoded !== "Type3") continue;
      const procedures = await dictionary(dictGet(font, "CharProcs"));
      const inherited = await dictionary(dictGet(font, "Resources"), "Resources") ?? resources;
      if (procedures) for (const entry of procedures.entries) yield* auxiliary(entry.value, inherited);
    }
    const annotations = (await document.lookup(dictGet(page.dict, "Annots")))?.value;
    if (annotations?.kind === "array") for (const node of annotations.items) {
      await checkpoint();
      const annotation = await dictionary(node);
      const appearance = annotation ? await dictionary(dictGet(annotation, "AP")) : undefined;
      if (appearance) yield* auxiliary(dictGet(appearance, "N"), resources);
    }
  }
}
