import { discardUnreachableRetainedObjects } from "../cos/garbage-collection.js";
import { serializeRetainedObjectStreams } from "../cos/retained-object-streams.js";
import { serializeLinearizedRetainedChunks } from "../cos/retained-linearization.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictDelete, dictGet, dictSet, type PdfCosDict, type PdfCosNode, type PdfCosRef } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { PdfReferenceSet } from "../cos/reference-set.js";
import { retainedCosObjects } from "../cos/retained-objects.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { pdfOutputStreamDictionary, serializeRetainedCosDocumentChunks } from "../cos/retained-writer.js";
import { serializeCosNodeChunks, type SerializeCosOptions } from "../cos/writer.js";
import { PdfError } from "../errors.js";
import type { PdfRetainedDocument } from "../retained-document.js";

export interface RetainedPageRotation {
  /** Zero-based page index in the retained document. */
  readonly pageIndex: number;
  /** A safe integer multiple of 90; normalized to a quarter turn. */
  readonly degrees: number;
  readonly relative?: boolean;
}

export interface SaveRetainedDocumentOptions {
  readonly linearize?: boolean;
  /** Drop objects outside the output trailer and page graph. */
  readonly removeUnreferencedObjects?: boolean;
  readonly qdf?: boolean;
  /** Retained snapshots keep their encoded streams; normalization prevents packing. */
  readonly normalizeContent?: boolean;
  readonly compressionLevel?: number | undefined;
  readonly decodeLevel?: SerializeCosOptions["decodeLevel"];
  /** Flate-compress unfiltered streams, preserving existing encoded streams. */
  readonly compressStreams?: boolean;
  /** Decode and rewrite every stream using caller-backed staging. */
  readonly streamMode?: "preserve" | "compress" | "uncompress";
  readonly objectStreams?: "generate" | "disable" | "preserve";
  /** Ordered edits; duplicate page selections apply cumulatively. */
  readonly rotations?: Iterable<RetainedPageRotation> | AsyncIterable<RetainedPageRotation>;
  /** Defaults to the retained input version. */
  readonly version?: string;
  /** Remove the Adobe extension declaration when explicitly changing PDF versions. */
  readonly removeAdobeExtension?: boolean;
  /** Omit the original document identifier from the output trailer. */
  readonly omitId?: boolean;
  /** Remove document information except an existing modification date, and XMP. */
  readonly removeInfo?: boolean;
  readonly removeMetadata?: boolean;
  readonly removeStructure?: boolean;
  readonly removeAcroform?: boolean;
  readonly removePageLabels?: boolean;
  readonly maxObjects?: number;
  readonly maxPages?: number;
  readonly maxOutputBytes?: number;
  readonly maxRecursionDepth?: number;
  readonly chunkBytes?: number;
  readonly signal?: AbortSignal;
}

/** Save the complete retained graph with ordinary PdfDocument.save page-tree
 * semantics. Objects, payloads and page references use caller backing. */
export async function* saveRetainedDocumentChunks(document: PdfRetainedDocument, storage: PdfIndexStorage, options: SaveRetainedDocumentOptions = {}): AsyncGenerator<Uint8Array, void, void> {
  const signal = options.signal ?? new AbortController().signal, depthLimit = options.maxRecursionDepth ?? Infinity, maxPages = options.maxPages ?? Infinity;
  if (maxPages !== Infinity && (!Number.isSafeInteger(maxPages) || maxPages < 0)) throw new RangeError("Invalid page limit");
  if (depthLimit !== Infinity && (!Number.isSafeInteger(depthLimit) || depthLimit < 1)) throw new RangeError("Invalid save depth");
  const objects = new PdfMutableObjectStore(storage, { ...options, signal }), pages = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const parents = new PdfMutableObjectStore(storage, { ...options, signal });
  let infoRef = document.crossReference.infoRef;
  const pageBase = pages.allocate(0); let pageCount = 0, work = 0, failed = false, mayLinearize = options.linearize === true;
  const resolve = async (node: PdfCosNode | undefined) => {
    const found = await document.lookup(node);
    return found?.reference ? (await objects.get(found.reference.objectNumber))?.value : found?.value;
  };
  // Keep only inheritance fields in caller backing. Re-reading a flat parent's
  // Kids for each missing page attribute otherwise does quadratic parse work.
  // Alias records point to the final identity so page edits can invalidate it.
  async function resolveParent(node: PdfCosNode | undefined): Promise<PdfCosNode | undefined> {
    if (node?.kind !== "ref") return resolve(node);
    const cached = await parents.get(node.objectNumber);
    if (cached?.generationNumber === node.generationNumber) return cached.value.kind === "ref" ? resolveParent(cached.value) : cached.value;
    const found = await document.lookup(node);
    const object = found?.reference ? await objects.get(found.reference.objectNumber) : undefined;
    if (object?.value.kind !== "dict") return found?.reference ? object?.value : found?.value;
    const value: PdfCosDict = { kind: "dict", entries: object.value.entries.filter(entry => ["Parent", "Resources", "MediaBox", "CropBox", "Rotate"].includes(entry.key.decoded)) };
    await parents.set({ objectNumber: object.objectNumber, generationNumber: object.generationNumber, value });
    if (object.objectNumber !== node.objectNumber) await parents.set({ objectNumber: node.objectNumber, generationNumber: node.generationNumber, value: cosRef(object.objectNumber, object.generationNumber) });
    return value;
  }
  async function checkpoint(depth = 0) {
    signal.throwIfAborted(); if (depth > depthLimit) throw new PdfError("E_LIMIT", "PDF save page inheritance depth limit exceeded");
    if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted();
  }
  async function inherited(page: PdfCosDict, ref: PdfCosRef, key: string, integerOnly = false): Promise<PdfCosNode | undefined> {
    const seen = new PdfReferenceSet(storage, Infinity, signal); let current: PdfCosDict | undefined = page, depth = 0, failed = false;
    try {
      await seen.add(ref.objectNumber);
      while (current) {
        await checkpoint(++depth);
        const node = dictGet(current, key);
        if (node) {
          const value = await resolve(node);
          if (!integerOnly || (value?.kind === "number" && value.isInteger && !value.raw.includes("."))) return value;
        }
        const parent = dictGet(current, "Parent"); if (parent?.kind === "ref" && !await seen.add(parent.objectNumber)) break;
        const next = await resolveParent(parent); current = next?.kind === "dict" ? next : undefined;
      }
      return undefined;
    } catch (error) { failed = true; throw error; }
    finally { await seen.close().catch(error => { if (!failed) throw error; }); }
  }
  async function* references() {
    for (let i = 0; i < pageCount; i++) {
      await checkpoint(); const bytes = await pages.read(pageBase + i * 16, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      yield cosRef(view.getFloat64(0), view.getFloat64(8));
    }
  }
  async function applyRotations() {
    for await (const edit of options.rotations ?? []) {
      await checkpoint();
      if (!Number.isSafeInteger(edit.pageIndex) || edit.pageIndex < 0 || edit.pageIndex >= pageCount) throw new RangeError("Page index out of bounds");
      if (!Number.isSafeInteger(edit.degrees) || edit.degrees % 90 !== 0) throw new RangeError("Page rotation must be a multiple of 90 degrees");
      const bytes = await pages.read(pageBase + edit.pageIndex * 16, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const object = (await objects.get(view.getFloat64(0)))!, dict = object.value as PdfCosDict;
      const original = edit.relative ? await inherited(dict, cosRef(object.objectNumber, object.generationNumber), "Rotate", true) : undefined, normalized = original?.kind === "number" ? ((original.value % 360) + 360) % 360 : 0;
      const current = edit.relative && (normalized === 90 || normalized === 180 || normalized === 270) ? normalized : 0;
      const degrees = (current + ((edit.degrees % 360) + 360) % 360) % 360;
      dictSet(dict, "Rotate", cosNumber(degrees)); await objects.set({ ...object, value: dict }); await parents.delete(object.objectNumber);
    }
  }
  const encoder = new TextEncoder();
  async function* pageTree(dict: PdfCosDict, ref: PdfCosRef) {
    const object = (await objects.get(ref.objectNumber))!;
    if (object.stream) dict = pdfOutputStreamDictionary(dict, object.stream.length);
    let kids; for (const entry of dict.entries) if (entry.key.decoded === "Kids") kids = entry;
    yield encoder.encode("<<\n");
    for (const entry of dict.entries) {
      yield* serializeCosNodeChunks(entry.key, { chunkBytes: options.chunkBytes ?? 16384, maxRecursionDepth: depthLimit, signal }, 1); yield encoder.encode(" ");
      if (entry === kids) {
        if (pageCount && depthLimit < 2) throw new PdfError("E_LIMIT", "PDF save depth limit exceeded");
        yield encoder.encode("[ "); for await (const ref of references()) yield encoder.encode(`${ref.objectNumber} ${ref.generationNumber} R `); yield encoder.encode("]");
      } else yield* serializeCosNodeChunks(entry.value, { chunkBytes: options.chunkBytes ?? 16384, maxRecursionDepth: depthLimit, signal }, 1);
      yield encoder.encode("\n");
    }
    yield encoder.encode(">>");
    if (object.stream) { yield encoder.encode("\nstream\n"); yield* object.stream.chunks; yield encoder.encode("\nendstream"); }
  }
  try {
    if (options.removeUnreferencedObjects) {
      // Establish membership using values only. In particular, an earlier
      // resource/page edit may already have detached large stream payloads.
      // Keep the original identity high-water mark for subsequent allocations.
      let count = 0;
      for await (const entry of document.crossReference.index.entries(signal)) {
        await checkpoint(); if (entry.type === "free") continue;
        if (++count > (options.maxObjects ?? Infinity)) throw new PdfError("E_LIMIT", "PDF retained object count limit exceeded");
        const generationNumber = entry.generationNumber ?? 0, object = await document.objects.get(entry.objectNumber, generationNumber);
        if (!object) throw new PdfError("E_PARSE", "Missing indexed PDF object");
        const type = object.value.kind === "dict" ? dictGet(object.value, "Type") : undefined;
        if (object.stream && type?.kind === "name" && type.decoded === "ObjStm") continue;
        await objects.set({ objectNumber: entry.objectNumber, generationNumber, value: object.stream && object.value.kind === "dict"
          ? pdfOutputStreamDictionary(object.value, object.stream.end - object.stream.start) : object.value });
      }
      async function* sourceRoots() {
        // Logical page selections and inline Info need not be indirect trailer
        // roots. Inheritance references are still needed for page preparation.
        for await (const page of document.pages()) yield page.reference ?? page.dict;
        const info = document.crossReference.trailer && dictGet(document.crossReference.trailer, "Info");
        if (info?.kind === "dict") yield info;
      }
      await discardUnreachableRetainedObjects(objects, storage, document.crossReference, signal, sourceRoots());
    }
    for await (const object of retainedCosObjects(document, storage, { compressionLevel: options.compressionLevel, decodeLevel: options.decodeLevel, ...(options.compressStreams ? { compressStreams: true } : {}), ...(options.streamMode ? { streamMode: options.streamMode } : {}), ...(options.normalizeContent ? { normalizeContent: true } : {}), ...(options.maxObjects === undefined ? {} : { maxObjects: options.maxObjects }), ...(options.maxOutputBytes === undefined ? {} : { maxStreamBytes: options.maxOutputBytes }), signal })) {
      const type = object.value.kind === "dict" ? dictGet(object.value, "Type") : undefined;
      // Members are expanded separately into the mutable store. Replaying their
      // old container would expose stale definitions alongside edited objects.
      if (object.stream && type?.kind === "name" && type.decoded === "ObjStm") {
        for await (const ignored of object.stream.chunks) void ignored;
        continue;
      }
      if (!object.stream && object.value.kind === "dict" && dictGet(object.value, "Linearized") !== undefined) mayLinearize = true;
      if (options.removeUnreferencedObjects && !await objects.get(object.objectNumber)) {
        // Still consume and validate within the producer's lifetime: decrypted
        // and transformed streams own temporary backing until it advances.
        let length = 0;
        if (object.stream) for await (const bytes of object.stream.chunks) {
          signal.throwIfAborted();
          if (bytes.length > object.stream.length - length) throw new PdfError("E_PARSE", "Excess mutable PDF stream bytes");
          length += bytes.length;
        }
        if (length !== (object.stream?.length ?? 0)) throw new PdfError("E_PARSE", "Incomplete mutable PDF stream bytes");
        continue;
      }
      // The writer emits a direct Length; its old indirect value is not a root.
      await objects.set(object.stream && object.value.kind === "dict"
        ? { ...object, value: pdfOutputStreamDictionary(object.value, object.stream.length) } : object);
    }
    const trailerInfo = document.crossReference.trailer && dictGet(document.crossReference.trailer, "Info");
    if (trailerInfo?.kind === "dict") infoRef = await objects.allocate(trailerInfo);
    if (options.removeInfo && infoRef) {
      const found = await document.lookup(infoRef), object = await objects.get(found?.reference?.objectNumber ?? infoRef.objectNumber);
      if (object?.value.kind === "dict" && !object.stream) {
        const date = dictGet(object.value, "ModDate"); object.value.entries.length = 0;
        if (date) dictSet(object.value, "ModDate", date); else infoRef = undefined;
        await objects.set(object);
      }
    }
    const catalog = await resolve(document.crossReference.rootRef);
    const catalogObject = await document.lookup(document.crossReference.rootRef);
    if (catalog?.kind === "dict" && !catalogObject?.stream) {
      if (options.version) dictDelete(catalog, "Version");
      if (options.removeAdobeExtension) {
        const extensions = await resolve(dictGet(catalog, "Extensions"));
        if (extensions?.kind === "dict") {
          dictDelete(extensions, "ADBE");
          if (extensions.entries.length) dictSet(catalog, "Extensions", extensions);
          else dictDelete(catalog, "Extensions");
        }
      }
      if (options.removeInfo || options.removeMetadata) dictDelete(catalog, "Metadata");
      if (options.removeStructure) { dictDelete(catalog, "StructTreeRoot"); dictDelete(catalog, "MarkInfo"); }
      if (options.removeAcroform) dictDelete(catalog, "AcroForm");
      if (options.removePageLabels) dictDelete(catalog, "PageLabels");
      if (options.removeAdobeExtension) {
        const extensions = await resolve(dictGet(catalog, "Extensions"));
        if (extensions?.kind === "dict") dictSet(catalog, "Extensions", { ...extensions, entries: extensions.entries.filter(entry => entry.key.decoded !== "ADBE") });
      }
    }
    let pagesRef: PdfCosRef | undefined, pagesDict: PdfCosDict | undefined;
    if (catalog?.kind === "dict") {
      const node = dictGet(catalog, "Pages"), value = await resolve(node);
      if (node?.kind === "ref" && value?.kind === "dict") { pagesRef = node; pagesDict = value; }
      for await (const page of document.pages()) {
        await checkpoint(); if (pageCount >= maxPages) throw new PdfError("E_LIMIT", "PDF save page limit exceeded");
        const ref = page.reference ?? await objects.allocate(page.dict);
        const bytes = new Uint8Array(16), view = new DataView(bytes.buffer); view.setFloat64(0, ref.objectNumber); view.setFloat64(8, ref.generationNumber);
        await pages.write(pages.allocate(16), bytes); pageCount++;
      }
      await applyRotations();
      for await (const ref of references()) {
        const dict = (await objects.get(ref.objectNumber))!.value as PdfCosDict;
        const resources = await resolve(dictGet(dict, "Resources"));
        if (resources?.kind !== "dict") {
          const source = await inherited(dict, ref, "Resources"), entries = [];
          if (source?.kind === "dict") for (const entry of source.entries) {
            const value = await resolve(entry.value);
            entries.push({ key: { ...entry.key }, value: value?.kind === "dict" ? cosDict(Object.fromEntries(value.entries.map(item => [item.key.decoded, item.value]))) : entry.value });
          }
          dictSet(dict, "Resources", { kind: "dict", entries });
        }
        for (const key of ["MediaBox", "CropBox", "Rotate"]) if (!dictGet(dict, key)) { const value = await inherited(dict, ref, key); if (value) dictSet(dict, key, value); }
        await objects.set({ ...(await objects.get(ref.objectNumber))!, value: dict }); await parents.delete(ref.objectNumber);
      }
      if (!pagesRef) { pagesDict = cosDict({ Type: cosName("Pages"), Count: cosNumber(0), Kids: cosArray([]) }); pagesRef = await objects.allocate(pagesDict); dictSet(catalog, "Pages", pagesRef); }
      for await (const ref of references()) {
        const object = (await objects.get(ref.objectNumber))!, dict = object.value as PdfCosDict;
        dictSet(dict, "Parent", pagesRef); await objects.set({ ...object, value: dict });
      }
      pagesDict = (await objects.get(pagesRef.objectNumber))!.value as PdfCosDict;
      dictSet(pagesDict, "Kids", cosArray([])); dictSet(pagesDict!, "Count", cosNumber(pageCount));
      await objects.set({ ...(await objects.get(pagesRef.objectNumber))!, value: pagesDict! });
      await objects.set({ ...(await objects.get(document.crossReference.rootRef.objectNumber))!, value: catalog });
    } else await applyRotations();
    async function* output() {
      for await (const object of objects.outputObjects()) {
        if (object.objectNumber !== pagesRef?.objectNumber) { yield object; continue; }
        let length = 0; for await (const bytes of pageTree(pagesDict!, pagesRef!)) length += bytes.length;
        yield { objectNumber: object.objectNumber, generationNumber: object.generationNumber, body: { length, chunks: pageTree(pagesDict!, pagesRef!) } };
      }
    }
    const ref = document.crossReference;
    const configured = { ...options, linearize: options.linearize || (!options.qdf && mayLinearize), trailer: ref.trailer, rootRef: ref.rootRef, infoRef, idArray: options.omitId ? undefined : ref.idArray, version: options.objectStreams === "generate" && Number.parseFloat(options.version ?? ref.version) < 1.5 ? "1.5" : options.version ?? ref.version, signal };
    // The flattened Kids array is serialized from caller-backed page references.
    if (options.removeUnreferencedObjects) await discardUnreachableRetainedObjects(objects, storage, configured, signal, references());
    async function* ordinary() {
      if (mayLinearize || options.qdf) yield* serializeLinearizedRetainedChunks(objects, storage, configured, output);
      else yield* serializeRetainedCosDocumentChunks({ ...configured, objects: output() }, storage);
    }
    if (!options.qdf && options.objectStreams === "generate" && !options.normalizeContent && !mayLinearize) yield* serializeRetainedObjectStreams(objects, storage, configured, output, ordinary);
    else yield* ordinary();
  } catch (error) { failed = true; throw error; }
  finally { const results = await Promise.allSettled([objects.close(), parents.close(), pages.close()]); if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
}
