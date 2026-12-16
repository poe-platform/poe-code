import { streamBidiText } from "./extract/bidi-text-stream.js";
import { transformTextGlyph } from "./extract/text-glyphs.js";
import { readPdfDictionaryValue } from "./content/stored-dictionary.js";
import type { ExtractTextOptions } from "./extract/text.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosNumber, decodePdfString, decodeStoredPdfString, dictGet, dictSet, type ByteSpan, type PdfCosArray, type PdfCosDict, type PdfCosNode, type PdfCosRef, type PdfRect, type PdfStoredItems } from "./ast.js";
import { annotationNameDestinationSteps, annotationPageNumberSteps, extractPageAnnotationSteps, type PdfAnnotationFrame, type PdfAnnotationResult } from "./content/annotations.js";
import { PdfArrayCursor } from "./content/array-cursor.js";
import { evaluateRetainedContentSteps } from "./content/retained-evaluator.js";
import { prepareRetainedPageContent, type PdfRetainedPageEvaluationOptions } from "./content/retained-page.js";
import { StoredMetadataStack, readStoredRecord } from "./content/stored-record.js";
import type { PdfMutableObjectStore } from "./cos/mutable-object-store.js";
import { PdfNameIndex } from "./cos/name-index.js";
import type { PdfIndexStorage } from "./cos/object-index.js";
import { openPdfObjectReader, type OpenPdfObjectReaderOptions, type PdfOpenedObjectReader } from "./cos/object-reader.js";
import { PdfReferenceSet } from "./cos/reference-set.js";
import { openStoredPdfObjectReader, type OpenStoredPdfOptions } from "./cos/stored-object-reader.js";
import type { ValueArrayStorage } from "./cos/value-parser.js";
import { PdfError } from "./errors.js";
import { streamLogicalTextChunks, type PdfLogicalTextOptions } from "./extract/logical-text-stream.js";
import { PdfRawTextIndex, type PdfRawTextIndexOptions } from "./extract/raw-text-index.js";
import { streamRawTextChunks, type PdfRawTextOptions } from "./extract/raw-text-stream.js";
import type { PdfFileSource } from "./source.js";
import { PdfStagingStorage } from "./staging-budget.js";

export interface PdfRetainedDocumentOptions extends OpenPdfObjectReaderOptions {
  readonly maxPages?: number;
  readonly maxPageTreeDepth?: number;
  /** Aggregate live visited-index staging for each page walk. */
  readonly maxTraversalStagingBytes?: number;
}
export type PdfStoredDocumentOptions = PdfRetainedDocumentOptions & OpenStoredPdfOptions & {
  /** Replay caller-backed logical pages when edits change the catalog tree. */
  readonly pageReferences?: () => Iterable<PdfCosRef> | AsyncIterable<PdfCosRef>;
};
export interface PdfRetainedValue {
  readonly value: PdfCosNode;
  readonly reference?: PdfCosRef;
  /** Encoded stream span in its reader's backing; stored spans are payload-relative. */
  readonly stream?: ByteSpan;
}
export interface PdfRetainedPageAttributes {
  readonly userUnit: number;
  readonly mediaBox: PdfRect;
  readonly cropBox: PdfRect;
  readonly bleedBox: PdfRect;
  readonly trimBox: PdfRect;
  readonly artBox: PdfRect;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly resources: PdfCosDict;
}
function limit(value: number | undefined, name: string, fallback: number): number {
  const result = value ?? fallback;
  if (result !== Infinity && (!Number.isSafeInteger(result) || result < 0)) throw new RangeError(`Invalid ${name}`);
  return result;
}

/** Read-oriented retained document owner. Pages and payloads are visited on
 * demand; only a bounded traversal path and external duplicate indexes persist.
 * The caller owns source and values/pages it elects to retain. */
export class PdfRetainedReader {
  readonly objects: PdfOpenedObjectReader["reader"];
  readonly crossReference: PdfOpenedObjectReader["crossReference"];
  readonly encryption: PdfOpenedObjectReader["encryption"];
  readonly depthLimit: number;
  protected readonly walks = new Set<AsyncGenerator<unknown, void, void>>();
  private closing: Promise<void> | undefined;
  private readonly opened: PdfOpenedObjectReader;
  private readonly store: PdfMutableObjectStore | undefined;
  protected readonly storage: PdfIndexStorage;
  protected readonly options: PdfRetainedDocumentOptions;
  private readonly controller: AbortController;
  private readonly pageReferences: PdfStoredDocumentOptions["pageReferences"];
  protected constructor(state: PdfRetainedReaderState) {
    this.store = state.store;
    this.opened = state.opened; this.storage = state.storage; this.options = state.options;
    this.controller = state.controller; this.pageReferences = state.pageReferences;
    this.objects = state.opened.reader; this.crossReference = state.opened.crossReference; this.encryption = state.opened.encryption;
    this.depthLimit = state.options.maxPageTreeDepth!;
  }

  static async open(source: PdfFileSource, storage: PdfIndexStorage, options: PdfRetainedDocumentOptions = {}): Promise<PdfRetainedReader> {
    return new PdfRetainedReader(await openRetainedSource(source, storage, options));
  }

  protected assertOpen(): void {
    if (this.closing) throw new PdfError("E_CAPABILITY", "Retained PDF document is closed");
    this.options.signal?.throwIfAborted();
  }

  /** Resolve a bounded reference chain, retaining the final stream's identity. */
  async lookup(node: PdfCosNode | undefined, arrays: ValueArrayStorage = this.options.valueArrays ?? {}, arrayPathPrefix?: readonly string[], storeRootDictionary = false, rootArrayStorage?: ValueArrayStorage["arrayStorage"]): Promise<PdfRetainedValue | undefined> {
    this.assertOpen();
    if (rootArrayStorage) arrays = {...arrays, arrayStorage: arrays.arrayStorage ?? rootArrayStorage, storeRootArray: true};
    if(storeRootDictionary && arrays.dictionaryStorage) arrays={...arrays,storeRootDictionary:true};
    if (arrayPathPrefix) arrays = { ...arrays, arrayPathPrefix,
      ...(arrayPathPrefix.length && arrays.storedDictionaryKeys?.includes(arrayPathPrefix[arrayPathPrefix.length - 1]!) ? { storeRootDictionary: true } : {}),
      ...(arrayPathPrefix.length && arrays.storedArrayKeys?.includes(arrayPathPrefix[arrayPathPrefix.length - 1]!) ? { storeRootArray: true } : {}),
      ...(arrayPathPrefix.length && arrays.storedStringKeys?.includes(arrayPathPrefix[arrayPathPrefix.length - 1]!) ? { storeRootString: true } : {}) };
    let reference: PdfCosRef | undefined;
    const visited = new PdfReferenceSet(this.storage, this.options.maxTraversalStagingBytes, this.options.signal);
    const maximum = this.options.maxRecursionDepth ?? 100;
    let depth = 0, failed = false;
    try {
      while (node?.kind === "ref") {
        if (depth >= maximum) throw new PdfError("E_LIMIT", "PDF reference depth limit exceeded");
        if (!await visited.add(node.objectNumber)) throw new PdfError("E_PARSE", "Circular PDF indirect reference");
        if (++depth % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        this.assertOpen();
        reference = node;
        const object = await this.objects.get(node.objectNumber, node.generationNumber, arrays);
        this.assertOpen();
        if (object?.stream) return { value: object.value, reference, stream: object.stream };
        node = object?.value;
      }
      return node ? { value: node, ...(reference ? { reference } : {}) } : undefined;
    } catch (error) { failed = true; throw error; }
    finally { await visited.close().catch(error => { if (!failed) throw error; }); }
  }

  /** Visit page dictionaries in inheritance order using caller-backed cycle state. */
  pageAncestors(first: PdfCosDict, keys?: readonly string[]): AsyncGenerator<PdfCosDict, void, void> {
    async function* visit(doc: PdfRetainedReader): AsyncGenerator<PdfCosDict, void, void> {
      doc.assertOpen(); doc.walks.add(work);
      const visited = new PdfReferenceSet(doc.storage, doc.options.maxTraversalStagingBytes, doc.options.signal);
      let current: PdfCosDict | undefined = first, depth = 0, failed = false;
      try {
        while (current) {
          if (depth++ > doc.depthLimit) throw new PdfError("E_LIMIT", "PDF inherited page depth limit exceeded");
          if (depth % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          doc.assertOpen();
          yield current;
          doc.assertOpen();
          const parent = dictGet(current, "Parent");
          if (parent?.kind === "ref" && !await visited.add(parent.objectNumber)) break;
          let resolved: PdfCosNode | undefined;
          if (keys && doc.store && parent?.kind === "ref" && parent.objectNumber > 0) {
            const object = await doc.store.get(parent.objectNumber, undefined, ["Parent", ...keys]);
            if (object?.generationNumber === parent.generationNumber) resolved = (await doc.lookup(object.value))?.value;
          } else resolved = (await doc.lookup(parent))?.value;
          current = resolved?.kind === "dict" ? resolved : undefined;
        }
      } catch (error) { failed = true; throw error; }
      finally { doc.walks.delete(work); await visited.close().catch(error => { if (!failed) throw error; }); }
    }
    const work = visit(this); return work;
  }

  /** Read one caller-backed array record with document cancellation and ownership. */
  async readArrayItem(items: PdfStoredItems, position: number): Promise<import("./ast.js").PdfCosArray> {
    this.assertOpen();
    const record = await readStoredRecord<PdfCosNode>(items.storage, position, this.options.signal);
    this.assertOpen();
    return cosArray([cosNumber(record.next), record.value]);
  }

  /** Stream one metadata field without expanding the information dictionary.
   * A present empty value emits an empty chunk; missing/nontext fields emit none.
   * Duplicate keys use the last definition, matching getInfoString(). */
  streamInfoValue(key: string): AsyncGenerator<string, void, void> {
    async function* visit(doc: PdfRetainedReader): AsyncGenerator<string, void, void> {
      doc.assertOpen(); doc.walks.add(work);
      const signal = doc.options.signal!;
      const shared = new PdfStagingStorage(doc.storage, doc.options.maxTraversalStagingBytes);
      const backing = new PagedStorage({ ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}), fs: shared.fs, cwd: shared.directory, env: {}, signal });
      let allocated = 0;
      const retained = {
        allocate(length: number) {
          const end = allocated + length;
          if (!Number.isSafeInteger(end) || end > (doc.options.maxTraversalStagingBytes ?? Infinity)) throw new PdfError("E_LIMIT", "PDF metadata staging byte limit exceeded");
          const position = backing.allocate(length); allocated = end; return position;
        },
        read: backing.read.bind(backing), write: backing.write.bind(backing)
      };
      const values: ValueArrayStorage = { dictionaryStorage: retained, arrayStorage: retained, stringStorage: retained, containerStorage: retained,
        deferDictionaryValues: true, deferArrayValues: true, storeRootDictionary: true, storeRootArray: true, storeRootString: true };
      let failed = false;
      try {
        const info = (await doc.lookup(doc.crossReference.infoRef ?? dictGet(doc.crossReference.trailer, "Info"), values))?.value;
        if (info?.kind !== "dict") return;
        const selected = await readPdfDictionaryValue(info, key, signal, { preserveDeferred: true });
        const value = (await doc.lookup(selected, values))?.value;
        if (value?.kind !== "string" && value?.kind !== "name") return;
        doc.assertOpen(); yield "";
        if (value.kind === "string" && value.storedBytes) {
          for await (const part of decodeStoredPdfString(value.storedBytes, signal)) { doc.assertOpen(); yield part; }
        } else {
          const text = value.kind === "name" ? value.decoded : decodePdfString(value);
          for (let at = 0; at < text.length; at += 2048) {
            if (at && at % 65536 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
            doc.assertOpen(); yield text.slice(at, at + 2048);
          }
        }
      } catch (error) { failed = true; throw error; }
      finally { doc.walks.delete(work); await backing.close().catch(error => { if (!failed) throw error; }); }
    }
    const work = visit(this); return work;
  }

  async info(): Promise<Readonly<Record<string, string>>> {
    const node = (await this.lookup(this.crossReference.infoRef ?? dictGet(this.crossReference.trailer, "Info")))?.value;
    const result: Record<string, string> = Object.create(null) as Record<string, string>;
    if (node?.kind === "dict") for (const entry of node.entries) {
      const value = (await this.lookup(entry.value))?.value;
      if (value?.kind === "string") result[entry.key.decoded] = decodePdfString(value);
      else if (value?.kind === "name") result[entry.key.decoded] = value.decoded;
    }
    return result;
  }

  /** Resolve the one-based numbering used by annotation destinations. */
  async annotationPageNumber(reference: PdfCosRef): Promise<number | undefined> {
    this.assertOpen();
    const visited = new PdfReferenceSet(this.storage, this.options.maxTraversalStagingBytes, this.options.signal);
    const backing = this.options.valueArrays?.storedArrayKeys?.includes("Kids") ? this.options.valueArrays.arrayStorage : undefined;
    const frames = backing ? new StoredMetadataStack<PdfAnnotationFrame>(backing, this.options.signal) : [] as PdfAnnotationFrame[];
    const work = annotationPageNumberSteps(this.crossReference.rootRef, reference, this.depthLimit);
    let failed = false;
    try {
      let step = work.next(), turns = 0;
      while (!step.done) {
        if (++turns % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        this.assertOpen();
        const request = step.value;
        if (request.kind === "resolve") {
          const resolved = await this.lookup(request.node, undefined, request.arrayKey ? [request.arrayKey] : undefined);
          step = work.next(resolved?.stream && resolved.value.kind === "dict"
            ? { kind: "stream", dict: resolved.value, rawBytes: new Uint8Array() } : resolved?.value);
        } else if (request.kind === "array-item") {
          step = work.next(await this.readArrayItem(request.items, request.position));
        } else if (request.kind === "push-traversal-frame") { await frames.push(request.frame); step = work.next(); }
        else if (request.kind === "pop-traversal-frame") step = work.next(await frames.pop());
        else if (request.kind === "visit-page") step = work.next(await visited.add(request.reference.objectNumber));
        else throw new TypeError("Unexpected annotation page lookup request");
      }
      return step.value;
    } catch (error) { failed = true; throw error; }
    finally { work.return(undefined); await visited.close().catch(error => { if (!failed) throw error; }); }
  }

  /** Resolve a named annotation destination with caller-backed path state. */
  async annotationNamedDestination(node: PdfCosNode | undefined, name: string): Promise<PdfCosNode | undefined> {
    this.assertOpen();
    const storage = new PdfStagingStorage(this.storage, this.options.maxTraversalStagingBytes);
    let names: PdfNameIndex | undefined;
    const flags = this.options.valueArrays?.arrayStorage;
    const pending: Array<{at:number;length:number}> = [];
    const signal = this.options.signal;
    async function initialize() {
      while(pending.length) {
        const {at,length}=pending.shift()!; signal?.throwIfAborted();
        await flags!.write(at,new Uint8Array(length),signal?{signal}:undefined); signal?.throwIfAborted();
      }
    }
    const indexStorage = flags ? {
      allocate(length:number) {const at=flags.allocate(length);pending.push({at,length});return at;},
      async read(at:number,length:number) {await initialize();signal?.throwIfAborted();const bytes=await flags.read(at,length,signal?{signal}:undefined);signal?.throwIfAborted();return bytes.slice();},
      async write(at:number,bytes:Uint8Array) {await initialize();signal?.throwIfAborted();await flags.write(at,bytes,signal?{signal}:undefined);signal?.throwIfAborted();}
    } : undefined;
    const references = indexStorage ? new IntegerTable(indexStorage) : undefined;
    const unusualReferences = indexStorage ? new IntegerTable(indexStorage) : undefined;
    const backing = this.options.valueArrays?.storedArrayKeys?.includes("Kids") ? flags : undefined;
    const frames = backing ? new StoredMetadataStack<PdfAnnotationFrame>(backing,this.options.signal) : [] as PdfAnnotationFrame[];
    const buffered = new Map<PdfCosNode|string,number>(), active = new Set<number>();
    const direct = new WeakMap<PdfCosNode,number>(); let failed = false;
    const work = annotationNameDestinationSteps(node,name,this.depthLimit);
    try {
      let step = work.next(), turns = 0;
      while(!step.done) {
        if (++turns % 256 === 0) await new Promise<void>(resolve=>setTimeout(resolve,0));
        this.assertOpen(); const request = step.value;
        let result: PdfAnnotationResult;
        if (request.kind === "resolve") {
          const resolved = await this.lookup(request.node,undefined,request.arrayKey?[request.arrayKey]:undefined);
          result = resolved?.stream && resolved.value.kind === "dict" ? {kind:"stream",dict:resolved.value,rawBytes:new Uint8Array()} : resolved?.value;
        } else if (request.kind === "array-item") result = await this.readArrayItem(request.items,request.position);
        else if (request.kind === "push-traversal-frame") await frames.push(request.frame);
        else if (request.kind === "pop-traversal-frame") result = await frames.pop();
        else if (request.kind === "enter-name-node") {
          const node = request.node;
          if (!flags) {
            const key = node.kind === "ref" ? `${node.objectNumber}:${node.generationNumber}` : node;
            let id=buffered.get(key); if(id===undefined){id=buffered.size;buffered.set(key,id);}
            if(!active.has(id)){active.add(id);result=id;}
            step=work.next(result);continue;
          }
          let id = node.kind === "ref" ? undefined : direct.get(node);
          if (node.kind === "ref") {
            // Standard PDF references fit a lossless 64-bit pair. Keep unusual
            // numeric identities supported through the exact string index.
            const packed = Number.isSafeInteger(node.objectNumber) && node.objectNumber >= 0 && node.objectNumber <= 0xffffffffffff
              && Number.isInteger(node.generationNumber) && node.generationNumber >= 0 && node.generationNumber <= 0xffff;
            let key: bigint;
            const table = packed ? references! : unusualReferences!;
            if (packed) key = BigInt(node.objectNumber) << 16n | BigInt(node.generationNumber);
            else {
              names ??= new PdfNameIndex(storage,Infinity,this.options.signal);
              key = BigInt((await names.intern(`${node.objectNumber}:${node.generationNumber}`)).index);
            }
            const found = await table.get(key);
            if (found !== undefined) id = Number(found);
            else { id = flags.allocate(1); await flags.write(id,Uint8Array.of(0),signal?{signal}:undefined); await table.set(key,BigInt(id)); }
          } else if (id === undefined) {
            id = flags.allocate(1); await flags.write(id,Uint8Array.of(0),signal?{signal}:undefined); direct.set(node,id);
          }
          if ((await flags.read(id!,1,signal?{signal}:undefined))[0] === 0) { await flags.write(id!,Uint8Array.of(1),signal?{signal}:undefined); result = id; }
        } else if (request.kind === "leave-name-node") { if(flags) await flags.write(request.identity,Uint8Array.of(0),signal?{signal}:undefined); else active.delete(request.identity); }
        else throw new TypeError("Unexpected annotation name lookup request");
        step = work.next(result);
      }
      return step.value;
    } catch(error) {failed = true; throw error;}
    finally {
      work.return(undefined);
      const results = await Promise.allSettled([names?.close()]);
      if(!failed) for(const result of results) if(result.status === "rejected") await Promise.reject(result.reason);
    }
  }

  pages(): AsyncGenerator<PdfRetainedPage, void, void> {
    async function* visit(doc: PdfRetainedReader): AsyncGenerator<PdfRetainedPage, void, void> {
      doc.assertOpen(); doc.walks.add(work);
      const visited = new PdfReferenceSet(doc.storage, doc.options.maxTraversalStagingBytes, doc.options.signal);
      let count = 0;
      let failed = false;
      async function* walk(first: PdfCosNode | undefined): AsyncGenerator<PdfRetainedPage, void, void> {
        type Frame = { kids: PdfCosArray; index: number; position: number; depth: number; inherited: PdfCosDict };
        // Buffered callers retain their existing bounded-by-depth convenience
        // path. Source-backed Kids share the caller's record storage, so pending
        // sibling cursors need no resident ancestor chain.
        const backing = doc.options.valueArrays?.storedArrayKeys?.includes("Kids") ? doc.options.valueArrays.arrayStorage : undefined;
        const frames = backing ? new StoredMetadataStack<Frame>(backing, doc.options.signal) : [] as Frame[];
        let frame: Frame | undefined, node = first, depth = 0, turns = 0;
        while (true) {
          if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          doc.assertOpen();
          if (!node) {
            frame ??= await frames.pop();
            if (!frame) return;
            const stored = frame.kids.storedItems, length = stored?.length ?? frame.kids.items.length;
            if (!Number.isSafeInteger(length) || length < 0) throw new RangeError("Invalid stored array length");
            if (frame.index === length) {
              if (stored && frame.position !== -1) throw new Error("Invalid stored array terminator");
              frame = undefined; continue;
            }
            if (stored) {
              const record = await readStoredRecord<PdfCosNode>(stored.storage, frame.position, doc.options.signal);
              frame.position = record.next; node = record.value;
            } else node = frame.kids.items[frame.index];
            frame.index++; depth = frame.depth;
            if (!node) continue;
          }
          const current = node; node = undefined;
          if (depth > doc.depthLimit) throw new PdfError("E_LIMIT", "PDF page tree depth limit exceeded");
          const resolved = await doc.lookup(current);
          if (resolved?.value.kind !== "dict") continue;
          const dict = resolved.value;
          const type = (await doc.lookup(dictGet(dict, "Type")))?.value;
          const kids = (await doc.lookup(dictGet(dict, "Kids"), undefined, ["Kids"]))?.value;
          if ((type?.kind === "name" && type.decoded === "Pages") || kids?.kind === "array") {
            // Only branches can cycle; repeated leaves are separate page occurrences.
            if (current.kind === "ref" && !await visited.add(current.objectNumber)) continue;
            if (kids?.kind === "array") {
              // Kids establishes ancestry even when a source Parent is missing,
              // dangling, or points into another branch. Retain only inheritable
              // fields, never ancestor Kids arrays or a resident parent chain.
              const inherited = cosDict({});
              for (const key of ["Resources", "MediaBox", "CropBox", "Rotate"]) {
                const value = dictGet(dict, key) ?? (frame && dictGet(frame.inherited, key));
                if (value) dictSet(inherited, key, value);
              }
              if (frame) await frames.push(frame);
              frame = {kids,index:0,position:kids.storedItems?.position ?? -1,depth:depth+1,inherited};
            }
          } else if ((type?.kind === "name" && type.decoded === "Page") || dictGet(dict, "MediaBox") || dictGet(dict, "Contents")) {
            if (count >= Math.min(doc.options.maxPages!, Number.MAX_SAFE_INTEGER)) throw new PdfError("E_LIMIT", "PDF page count limit exceeded");
            const page = frame ? cosDict({}) : dict;
            if (frame) {
              page.entries.push(...dict.entries.filter(entry => entry.key.decoded !== "Parent"));
              if (frame.inherited.entries.length) dictSet(page, "Parent", frame.inherited);
            }
            yield new PdfRetainedPage(doc, count++, page, current.kind === "ref" ? current : undefined);
          }
        }
      }
      try {
        if (doc.pageReferences) {
          for await (const reference of doc.pageReferences()) {
            doc.assertOpen();
            if (count >= Math.min(doc.options.maxPages!, Number.MAX_SAFE_INTEGER)) throw new PdfError("E_LIMIT", "PDF page count limit exceeded");
            const value = (await doc.lookup(reference))?.value;
            if (value?.kind !== "dict") throw new PdfError("E_PARSE", "Missing stored PDF page");
            yield new PdfRetainedPage(doc, count++, value, reference);
          }
        } else {
          const root = (await doc.lookup(doc.crossReference.rootRef))?.value;
          if (root?.kind === "dict") yield* walk(dictGet(root, "Pages"));
        }
      } catch (error) { failed = true; throw error; }
      finally {
        doc.walks.delete(work);
        try { await visited.close(); } catch (error) { if (!failed) await Promise.reject(error); }
      }
    }
    const work = visit(this);
    return work;
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      this.controller.abort(new PdfError("E_CANCELLED", "Retained PDF document is closed"));
      const results = await Promise.allSettled([...this.walks].map(walk => walk.return()));
      let failure: { error: unknown } | undefined;
      for (const result of results) if (result.status === "rejected" && result.reason !== this.controller.signal.reason) failure ??= { error: result.reason };
      try { await this.opened.close(); } catch (error) { failure ??= { error }; }
      if (failure) throw failure.error;
    })();
    return this.closing;
  }
}

export class PdfRetainedPage {
  constructor(private readonly document: PdfRetainedReader, readonly index: number, readonly dict: PdfCosDict, readonly reference?: PdfCosRef) {}

  async attributes(): Promise<PdfRetainedPageAttributes> {
    const values = new Map<string, PdfCosNode | undefined>();
    const boxes = new Map<string, PdfRect>();
    const keys = ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox", "Rotate", "Resources"];
    for await (const current of this.document.pageAncestors(this.dict, keys)) {
      for (const key of keys) {
        const entry = dictGet(current, key);
        if (values.has(key) || !entry) continue;
        const value = (await this.document.lookup(entry, undefined, key === "Resources" ? ["Resources"] : undefined))?.value;
        if (key.endsWith("Box")) {
          const rectangle = await box(value, this.document);
          if (!rectangle) continue;
          boxes.set(key, rectangle);
        }
        values.set(key, value);
      }
      if (values.size === keys.length) break;
    }
    async function box(node: PdfCosNode | undefined, document: PdfRetainedReader): Promise<PdfRect | undefined> {
      if (node?.kind !== "array" || node.items.length < 4) return undefined;
      const numbers: number[] = [];
      for (const item of node.items.slice(0, 4)) {
        const value = (await document.lookup(item))?.value;
        if (value?.kind !== "number") return undefined;
        numbers.push(value.value);
      }
      return numbers as unknown as PdfRect;
    }
    const mediaBox: PdfRect = boxes.get("MediaBox") ?? [0, 0, 612, 792];
    const cropBox = boxes.get("CropBox") ?? mediaBox;
    const rotation = values.get("Rotate");
    const resources = values.get("Resources");
    const unit = (await this.document.lookup(dictGet(this.dict, "UserUnit")))?.value;
    const normalizedRotation = rotation?.kind === "number" ? ((rotation.value % 360) + 360) % 360 : 0;
    return {
      mediaBox,
      cropBox,
      userUnit: unit?.kind === "number" && Number.isFinite(unit.value) && unit.value > 0 ? unit.value : 1,
      bleedBox: boxes.get("BleedBox") ?? cropBox,
      trimBox: boxes.get("TrimBox") ?? cropBox,
      artBox: boxes.get("ArtBox") ?? cropBox,
      rotation: normalizedRotation === 90 || normalizedRotation === 180 || normalizedRotation === 270 ? normalizedRotation : 0,
      resources: resources?.kind === "dict" ? resources : cosDict({}),
    };
  }

  /** Pull complete page paint operations, including annotation appearances and
   * widget fallback text. The caller owns results it retains. */
  async *evaluateSteps(storage: PdfIndexStorage, options: PdfRetainedPageEvaluationOptions = {}) {
    const maximum = options.maxResourceBytes ?? Infinity;
    if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new RangeError("Invalid maxResourceBytes");
    let admitted = 0;
    const configured = { ...options, maxResourceBytes: Infinity, onAllocation(bytes: number) {
      options.signal?.throwIfAborted();
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > Math.min(maximum, Number.MAX_SAFE_INTEGER) - admitted) throw new PdfError("E_LIMIT", "PDF page resource byte limit exceeded");
      const release = options.onAllocation?.(bytes); admitted += bytes;
      return () => { admitted -= bytes; release?.(); };
    } };
    const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
    configured.onAllocation(256);
    const attributes = await this.attributes();
    const prepared = await prepareRetainedPageContent(this.document, this, attributes.resources, attributes.rotation, shared, configured);
    const [x0, y0, x1, y1] = attributes.mediaBox;
    yield* evaluateRetainedContentSteps(this.document, prepared, {
      pageIndex: this.index, width: Math.abs(x1 - x0), height: Math.abs(y1 - y0),
      origin: [Math.min(x0, x1), Math.min(y0, y1)], rotation: attributes.rotation, resourcesDict: prepared.resources,
    }, shared, configured);
  }

  /** Stream UTF-8 raw-mode page text; share staging with content and resource
   * evaluation so a staged line cannot exceed the enclosing scratch allowance. */
  async *streamRawText(storage: PdfIndexStorage, options: PdfRetainedPageEvaluationOptions & PdfRawTextOptions = {}): AsyncGenerator<Uint8Array, void, void> {
    const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
    const owned = options.imageStorage || options.pathStorage ? undefined : new PagedStorage({ ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}), fs: shared.fs, cwd: shared.directory, env: {}, signal: options.signal ?? new AbortController().signal });
    const operations = this.evaluateSteps(shared, { ...options, ...(owned ? { pathStorage: owned } : {}), retainActualText: true, skipImages: true, skipGlyphOutlines: true });
    async function* glyphs() {
      for await (const event of operations) {
        if (!event.insideSoftMask && event.operation.kind === "glyph") yield transformTextGlyph(event.operation.value, options.textTransform);
      }
    }
    let failed = false;
    try { yield* streamRawTextChunks(glyphs(), shared, options); }
    catch (error) { failed = true; throw error; }
    finally { await owned?.close().catch(error => { if (!failed) throw error; }); }
  }

  /** Stream physical layout in bounded UTF-8 chunks, preserving pitch and rows. */
  async *streamLayoutText(storage: PdfIndexStorage, options: PdfRetainedPageEvaluationOptions & PdfRawTextIndexOptions & Pick<ExtractTextOptions,"fixedPitch"|"lineSpacing"|"inlineLinks"> & {readonly crop?:PdfRect} = {}): AsyncGenerator<Uint8Array,void,void> {
    const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
    const index=await this.indexText(shared,{...options,mode:"layout"});
    const encoder=new TextEncoder();let failed=false;
    try{for await(const part of index.layoutText(options)){options.signal?.throwIfAborted();yield encoder.encode(part);}}
    catch(error){failed=true;throw error;}
    finally{await index.close().catch(error=>{if(!failed)throw error;});}
  }

  /** Stream logical reading order from a caller-backed text index. */
  async *streamLogicalText(storage: PdfIndexStorage, options: PdfRetainedPageEvaluationOptions & PdfRawTextIndexOptions & PdfLogicalTextOptions = {}): AsyncGenerator<Uint8Array, void, void> {
    const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
    const index = await this.indexText(shared,{...options,mode:"logical"});
    let failed=false;
    try { yield* streamBidiText(streamLogicalTextChunks(index,options),shared,index.primaryLR,false,options); }
    catch(error){failed=true;throw error;}
    finally { await index.close().catch(error=>{if(!failed)throw error;}); }
  }

  /** Preserve the original raw-order entry point. */
  async indexRawText(storage: PdfIndexStorage, options: PdfRetainedPageEvaluationOptions & PdfRawTextIndexOptions = {}): Promise<PdfRawTextIndex> {
    return this.indexText(storage,{...options,mode:"raw"});
  }

  /** Index ordered text geometry and strings on caller storage. The caller
   * closes the returned index after consuming its block/line/word iterators. */
  async indexText(storage: PdfIndexStorage, options: PdfRetainedPageEvaluationOptions & PdfRawTextIndexOptions = {}): Promise<PdfRawTextIndex> {
    const shared = new PdfStagingStorage(storage, options.maxStagingBytes);
    const owned = options.imageStorage || options.pathStorage ? undefined : new PagedStorage({ ...(shared.memoryBudget ? { memoryBudget: shared.memoryBudget } : {}), fs: shared.fs, cwd: shared.directory, env: {}, signal: options.signal ?? new AbortController().signal });
    const operations = this.evaluateSteps(shared, { ...options, ...(owned ? { pathStorage: owned } : {}), retainActualText: true, skipImages: true, skipGlyphOutlines: true });
    async function* glyphs() {
      for await (const event of operations) if (!event.insideSoftMask && event.operation.kind === "glyph") yield transformTextGlyph(event.operation.value, options.textTransform);
    }
    let index: PdfRawTextIndex | undefined;
    try {
      const {mediaBox}=await this.attributes();
      index = await PdfRawTextIndex.create(glyphs(), shared, {...options,mode:options.mode??"logical",pageWidth:options.textTransform && options.pageBounds ? options.pageBounds[2]-options.pageBounds[0] : Math.abs(mediaBox[2]-mediaBox[0])});
      await owned?.close();
      return index;
    } catch (error) {
      await index?.close().catch(() => {});
      await owned?.close().catch(() => {});
      throw error;
    }
  }

  /** Pull one annotation at a time. Destination page lookup uses the document's
   * caller-backed traversal index, without retaining a document-wide page map. */
  async *annotations(): AsyncGenerator<import("./ast.js").PdfLinkAnnotation, void, void> {
    const work = extractPageAnnotationSteps(this.dict, this.document.crossReference.rootRef);
    try {
      let step = work.next(), turns = 0;
      while (!step.done) {
        if (++turns % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        const request = step.value;
        let result: PdfAnnotationResult;
        if (request.kind === "annotation") yield request.annotation;
        else if (request.kind === "resolve") {
          const resolved = await this.document.lookup(request.node, undefined, request.arrayKey ? [request.arrayKey] : undefined);
          result = resolved?.stream && resolved.value.kind === "dict"
            ? { kind: "stream", dict: resolved.value, rawBytes: new Uint8Array() } : resolved?.value;
        }
        else if (request.kind === "array-item") {
          result = await this.document.readArrayItem(request.items, request.position);
        }
        else if (request.kind === "page-number") result = await this.document.annotationPageNumber(request.reference);
        else if (request.kind === "named-destination") result = await this.document.annotationNamedDestination(request.node,request.name);
        else throw new TypeError("Unexpected annotation request");
        step = work.next(result);
      }
    } finally { work.return(); }
  }

  /** Preserve the buffered page API's newline after each content-array stream. */
  async *streamContents(): AsyncGenerator<Uint8Array, void, void> {
    const content = await this.document.lookup(dictGet(this.dict, "Contents"), undefined, ["Contents"]);
    if (content?.stream && content.reference) yield* this.document.objects.decodeStream(content.reference.objectNumber, content.reference.generationNumber);
    else if (content?.value.kind === "array") {
      const cursor = new PdfArrayCursor(content.value);
      let turns = 0;
      while (true) {
        if (++turns % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        const work = cursor.next();
        let step = work.next();
        while (!step.done) step = work.next(await this.document.readArrayItem(step.value.items, step.value.position));
        if (step.value.done) break;
        const stream = await this.document.lookup(step.value.value);
        if (!stream?.stream || !stream.reference) continue;
        yield* this.document.objects.decodeStream(stream.reference.objectNumber, stream.reference.generationNumber);
        yield new Uint8Array([10]);
      }
    }
  }
}

interface PdfRetainedReaderState {
  readonly store?: PdfMutableObjectStore;
  readonly opened: PdfOpenedObjectReader;
  readonly storage: PdfIndexStorage;
  readonly options: PdfRetainedDocumentOptions;
  readonly controller: AbortController;
  readonly pageReferences?: PdfStoredDocumentOptions["pageReferences"];
}

export async function openRetainedSource(source: PdfFileSource, storage: PdfIndexStorage, options: PdfRetainedDocumentOptions = {}): Promise<PdfRetainedReaderState> {
  const maxPages = limit(options.maxPages, "maxPages", Infinity);
  const maxPageTreeDepth = limit(options.maxPageTreeDepth, "maxPageTreeDepth", 100);
  const maxTraversalStagingBytes = limit(options.maxTraversalStagingBytes, "maxTraversalStagingBytes", Infinity);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const configured = { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), ...options, signal, maxPages, maxPageTreeDepth, maxTraversalStagingBytes };
  const opened = await openPdfObjectReader(source, storage, configured);
  return { opened, storage, options: configured, controller };
}

export async function openRetainedStore(store: PdfMutableObjectStore, storage: PdfIndexStorage, options: PdfStoredDocumentOptions): Promise<PdfRetainedReaderState> {
  const maxPages = limit(options.maxPages, "maxPages", Infinity);
  const maxPageTreeDepth = limit(options.maxPageTreeDepth, "maxPageTreeDepth", 100);
  const maxTraversalStagingBytes = limit(options.maxTraversalStagingBytes, "maxTraversalStagingBytes", Infinity);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const configured = { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), ...options, signal, maxPages, maxPageTreeDepth, maxTraversalStagingBytes };
  const opened = await openStoredPdfObjectReader(store, storage, configured);
  return { opened, store, storage, options: configured, controller, pageReferences: options.pageReferences };
}
