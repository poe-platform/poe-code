import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfError, PdfFileSource, PdfMutableObjectStore, PdfRetainedDocument, canDecodePdfFilters, cosName, cosStream, dictGet, dictSet, encodeJpegChunks, encodeJpegSteps, readPdfDictionaryEntries, readPdfDictionaryValue, retainedCosObjects, type PdfCosDict, type PdfDocument, type PdfIndexStorage, type PdfRetainedValue } from "@poe-code/pdf-ast";
import type { RetainedQpdfOptions } from "./retained.js";

type Minimums = Pick<RetainedQpdfOptions, "oiMinWidth" | "oiMinHeight" | "oiMinArea">;
function imageShape(dict: PdfCosDict, options: Minimums) {
  const width = dictGet(dict, "Width"), height = dictGet(dict, "Height"), bits = dictGet(dict, "BitsPerComponent"), color = dictGet(dict, "ColorSpace"), filter = dictGet(dict, "Filter") ?? dictGet(dict, "F");
  if (width?.kind !== "number" || height?.kind !== "number" || bits?.kind !== "number" || bits.value !== 8 || color?.kind !== "name") return;
  const w = Math.trunc(width.value), h = Math.trunc(height.value);
  if (![w, h].every(n => Number.isSafeInteger(n) && n > 0 && n <= 65535)) return;
  if (w <= options.oiMinWidth || h <= options.oiMinHeight || w * h <= options.oiMinArea) return;
  if (!canDecodePdfFilters(filter?.kind === "array" ? filter.items : [filter], "specialized")) return;
  const colorSpace = color.decoded === "DeviceGray" ? "gray" : color.decoded === "DeviceRGB" ? "rgb" : color.decoded === "DeviceCMYK" ? "cmyk" : undefined;
  return colorSpace ? { width: w, height: h, colorSpace, components: colorSpace === "gray" ? 1 : colorSpace === "rgb" ? 3 : 4 } as const : undefined;
}
function jpegDictionary(dict: PdfCosDict) {
  const result = { ...dict, entries: dict.entries.filter(entry => !["Filter", "F", "DecodeParms", "DP", "Length"].includes(entry.key.decoded)) };
  dictSet(result, "Filter", cosName("DCTDecode"));
  return result;
}

export function* optimizeImages(document: PdfDocument, options: Minimums): Generator<void, void, void> {
  const seen = new Set<number>(), memory = document.cos.memory;
  function* resources(dict: PdfCosDict, depth: number): Generator<void, void, void> {
    if (depth > 64) throw new PdfError("E_LIMIT", "PDF image form depth limit exceeded");
    const xobjects = document.cos.resolveDict(dictGet(dict, "XObject"));
    for (const entry of xobjects?.entries ?? []) {
      yield;
      const ref = entry.value;
      if (ref.kind !== "ref" || seen.has(ref.objectNumber)) continue;
      memory?.retain(32); seen.add(ref.objectNumber);
      const object = document.cos.objects.get(ref.objectNumber), stream = object?.value;
      if (!object || stream?.kind !== "stream") continue;
      const subtype = document.cos.resolve(dictGet(stream.dict, "Subtype"));
      if (subtype?.kind !== "name") continue;
      if (subtype.decoded === "Form") {
        yield* resources(document.cos.resolveDict(dictGet(stream.dict, "Resources")) ?? dict, depth + 1);
      } else if (subtype.decoded === "Image") {
        const resolved = { ...stream.dict, entries: stream.dict.entries.map(entry => { const value = document.cos.resolve(entry.value) ?? entry.value; return { ...entry, value: value.kind === "array" ? { ...value, items: value.items.map(item => document.cos.resolve(item) ?? item) } : value }; }) };
        const shape = imageShape(resolved, options); if (!shape) continue;
        let samples: Uint8Array;
        try { samples = document.cos.decodeStream(stream); }
        catch (error) { if (error instanceof PdfError && ["E_PARSE", "E_CAPABILITY"].includes(error.code)) continue; throw error; }
        if (samples.length !== shape.width * shape.height * shape.components) continue;
        const release = memory?.budget?.reserve(samples.length * 2 + 131072);
        try {
          const bytes = yield* encodeJpegSteps({ width: shape.width, height: shape.height, data: samples }, 75, shape.colorSpace, 72, 72, false, false, true);
          if (bytes.length < stream.rawBytes.length) {
            memory?.retain(bytes.length);
            document.cos.objects.set(ref.objectNumber, { ...object, value: cosStream(bytes, { dict: jpegDictionary(stream.dict), memory }) });
          }
        } finally { release?.(); }
      }
    }
  }
  for (const page of document.getPages()) yield* resources(page.getResourcesDict(), 0);
}

export async function optimizeRetainedImages(source: PdfRetainedDocument, storage: PdfIndexStorage, options: Minimums, signal: AbortSignal) {
  const store = new PdfMutableObjectStore(storage, { signal });
  const backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}) }), seen = new IntegerTable(backing);
  let document: PdfRetainedDocument | undefined;
  async function close() { try { await document?.close(); } finally { try { await store.close(); } finally { await backing.close(); } } }
  async function* resources(dict: PdfCosDict, depth: number): AsyncGenerator<PdfRetainedValue> {
    if (depth > 64) throw new PdfError("E_LIMIT", "PDF image form depth limit exceeded");
    const xobjects = await source.lookup(await readPdfDictionaryValue(dict, "XObject", signal));
    if (xobjects?.value.kind !== "dict") return;
    for await (const entry of readPdfDictionaryEntries(xobjects.value, signal)) {
      signal.throwIfAborted();
      const ref = entry.value;
      if (ref.kind !== "ref" || await seen.get(BigInt(ref.objectNumber))) continue;
      await seen.set(BigInt(ref.objectNumber), 1n);
      const image = await source.lookup(ref);
      if (!image?.stream || image.value.kind !== "dict") continue;
      const subtype = (await source.lookup(dictGet(image.value, "Subtype")))?.value;
      if (subtype?.kind !== "name") continue;
      if (subtype.decoded === "Image") yield image;
      else if (subtype.decoded === "Form") {
        const nested = await source.lookup(await readPdfDictionaryValue(image.value, "Resources", signal));
        yield* resources(nested?.value.kind === "dict" ? nested.value : dict, depth + 1);
      }
    }
  }
  async function* images() {
    for await (const page of source.pages()) yield* resources((await page.attributes()).resources, 0);
  }
  try {
    for await (const object of retainedCosObjects(source, storage, { signal })) await store.set(object);
    for await (const image of images()) {
      signal.throwIfAborted();
      if (!image.reference || !image.stream || image.value.kind !== "dict") continue;
      const object = await store.get(image.reference.objectNumber);
      if (!object?.stream || object.value.kind !== "dict") continue;
      const entries = [];
      for (const entry of image.value.entries) {
        const value = (await source.lookup(entry.value))?.value ?? entry.value;
        const items = [];
        if (value.kind === "array") for (const item of value.items) items.push((await source.lookup(item))?.value ?? item);
        entries.push({ ...entry, value: value.kind === "array" ? { ...value, items } : value });
      }
      const currentFilter = dictGet(object.value, "Filter");
      if (currentFilter?.kind === "name" && currentFilter.decoded === "DCTDecode") continue;
      const shape = imageShape({ kind: "dict", entries }, options); if (!shape) continue;
      let candidate: PdfFileSource | undefined;
      try {
        let length = 0;
        async function* samples() {
          for await (const bytes of source.objects.decodeStream(image.reference!.objectNumber, image.reference!.generationNumber)) { length += bytes.length; yield bytes; }
        }
        candidate = await PdfFileSource.fromStream(storage.fs, storage.directory, encodeJpegChunks(shape.width, shape.height, samples(), { quality: 75, colorSpace: shape.colorSpace, inputSamples: true, signal, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}) }), { signal, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}) });
        if (length === shape.width * shape.height * shape.components && candidate.size < image.stream.end - image.stream.start) await store.set({ ...object, value: jpegDictionary(image.value), stream: { length: candidate.size, chunks: candidate.stream(0, candidate.size, signal) } });
      } catch (error) { if (!(error instanceof PdfError) || !["E_PARSE", "E_CAPABILITY"].includes(error.code)) throw error; }
      finally { await candidate?.close(); }
    }
    document = await PdfRetainedDocument.openStore(store, storage, { ...source.crossReference, signal });
    return { document, close };
  } catch (error) { await close().catch(() => {}); throw error; }
}
