import { inherited as inheritedFieldSteps } from "./default-appearance.js";
import { sharedImageSteps } from "./shared-image.js";
import { mergeNamesSteps } from "./merge-names.js";
import { mergeOutputIntentsSteps, type OutputIntentMergeMode, type PdfOutputIntentWarning } from "./merge-output-intents.js";
import { mergeOptionalContentSteps } from "./merge-optional-content.js";
import { pruneArticleSteps } from "./prune-articles.js";
import { duplicateArticleSteps } from "./duplicate-articles.js";
import { mergeStructureSteps } from "./merge-structure.js";
import { pruneStructureSteps } from "./prune-structure.js";
import { duplicateStructureSteps } from "./duplicate-structure.js";
import { PdfMemoryArena } from "../memory-budget.js";
import { mergeFormResourcesSteps, renameFormAppearance } from "./form-defaults.js";
import { applicationTrailer } from "../cos/application-trailer.js";
import { canDecodePdfFilters } from "../cos/filter-stream.js";
import { stageDeflatedPdf } from "../cos/deflate-staging.js";
import { normalizeContentChunks } from "../content/normalize.js";
import { serializeRetainedObjectStreams } from "../cos/retained-object-streams.js";
import { serializeLinearizedRetainedChunks } from "../cos/retained-linearization.js";
import { PdfMergeOutlines } from "./retained-merge-outlines.js";
import { PdfMergeLabels } from "./retained-merge-labels.js";
import { PdfMergeAttachments } from "./retained-merge-attachments.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosString, decodePdfString, dictGet, dictSet, dictDelete, type PdfCosNode, type PdfCosDict, type PdfCosArray, type PdfRect } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { PdfNameIndex } from "../cos/name-index.js";
import { PdfReferenceSet } from "../cos/reference-set.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { serializeCosNodeBytes, serializeCosNodeChunks, type SerializeCosOptions } from "../cos/writer.js";
import { serializeRetainedCosDocumentChunks } from "../cos/retained-writer.js";
import { PdfFileSource } from "../source.js";
import { PdfError } from "../errors.js";
import { PdfRetainedDocument } from "../retained-document.js";

export interface CopyRetainedPageOptions {
  /** PDF header version for the copied output. Defaults to the highest effective source version, or 1.7 without sources. */
  readonly version?: string;
  /** Linearize the copied output for progressive loading. */
  readonly linearize?: boolean;
  readonly qdf?: boolean;
  /** Control packing copied objects into object streams. */
  readonly objectStreams?: "generate" | "disable" | "preserve";
  /** Emit streams decoded by earlier edits without their encoded filters. */
  readonly normalizeContent?: boolean;
  readonly compressionLevel?: number | undefined;
  readonly decodeLevel?: SerializeCosOptions["decodeLevel"];
  /** Flate-compress unfiltered streams, preserving existing encoded streams. */
  readonly compressStreams?: boolean;
  readonly uncompressStreams?: boolean;
  /** Override a source page's rotation before cloning its indirect values.
   * Return undefined to preserve the source; angles must be quarter turns. */
  readonly pageRotation?: (document: PdfRetainedDocument, index: number) => number | undefined | Promise<number | undefined>;
  /** Override copied page boxes after cloning. Source geometry is unrotated;
   * indices refer to the source document. Returning undefined preserves boxes. Optional contentWrapper streams bracket
   * the copied contents without decoding or collecting them. */
  readonly pageBoxes?: (size: { readonly width: number; readonly height: number }, index: number, geometry: { readonly mediaBox: PdfRect; readonly rotation: number }) => { readonly mediaBox?: PdfRect; readonly cropBox?: PdfRect; readonly contentWrapper?: readonly [string, string] } | undefined;
  /** Override copied metadata; null omits document information; an empty object keeps only the default producer. */
  readonly metadata?: Readonly<Record<string, string>> | null;
  /** Preserve the first source's complete Info dictionary, including custom and indirect values. */
  readonly preserveInfo?: boolean;
  /** Preserve source catalog entries when extracting pages, retaining the selected form fields. */
  readonly preserveCatalog?: boolean;
  /** Repeatable bounded chunks override metadata without collecting field values. */
  readonly metadataSource?: (key: string) => AsyncIterable<string>;
  /** Merge catalog name trees using copied page identities. */
  readonly includeNames?: boolean;
  /** Merge all source embedded files; the first occurrence of each name wins. */
  readonly includeAttachments?: boolean;
  /** Merge source page labels, offset by preceding copied pages; use with full-document selections. */
  readonly includePageLabels?: boolean;
  /** Preserve labels of selected pages, including reordered and repeated ranges.
   * QPDF leaves missing source labels blank instead of numbering them. */
  readonly selectPageLabels?: boolean | "qpdf";
  /** Preserve source outline hierarchies with full-document selection offsets. */
  readonly includeOutlines?: boolean;
  /** Preserve first-source output intents whose identifiers occur in later sources. */
  readonly includeOutputIntents?: boolean;
  readonly outputIntentWarning?: (warning: PdfOutputIntentWarning) => void | Promise<void>;
  /** Merge logical structure for complete input occurrences. */
  readonly includeStructure?: boolean;
  /** Allow page assembly to omit source XFA forms without interpreting their packets. */
  readonly omitXfa?: boolean;
  readonly maxObjects?: number;
  readonly maxPages?: number;
  readonly maxOutputBytes?: number;
  readonly maxRecursionDepth?: number;
  readonly chunkBytes?: number;
  readonly signal?: AbortSignal;
}
export type PdfRetainedPageIndices = number | Iterable<number> | AsyncIterable<number>;
export interface PdfRetainedPageSelection {
  readonly document: PdfRetainedDocument;
  readonly indices: PdfRetainedPageIndices;
  /** Caller-owned first copied object identities for later catalog copying, shared across batches. */
  readonly pageMap?: Pick<IntegerTable, "get" | "set">;
  /** Copy source catalog and application trailer entries using pageMap instead of selecting pages. */
  readonly copyCatalog?: boolean;
  /** PDFtk source occurrence: field identities shared across its selected pages.
   * Key zero holds the collision namespace; positive keys hold source field IDs. */
  readonly formState?: Pick<IntegerTable, "get" | "set">;
  /** Source layer identities across batches; key zero marks its imported registry. */
  readonly layerState?: Pick<IntegerTable, "get" | "set">;
  /** Immutable source image identities shared across selection batches. */
  readonly imageState?: Pick<IntegerTable, "get" | "set">;
  /** Resolve source pages to zero-based output positions across selection batches. */
  readonly pageDestination?: (index: number) => number | undefined | Promise<number | undefined>;
  /** Caller-owned membership for resource materialization across batches of
   * the same logical source. Keep the backing alive while copying. */
  readonly resourceState?: {
    has(index: number): boolean | Promise<boolean>;
    add(index: number): void | Promise<void>;
  };
}
export interface PdfRetainedPageCopy {
  /** Lazily open the unsaved copied graph for another retained operation. */
  openDocument(): Promise<PdfRetainedDocument>;
  chunks(): AsyncGenerator<Uint8Array, void, void>;
  close(): Promise<void>;
}

// A split owns this index; ordinary copies own one per active source. Only the
// source dictionaries and identities are shared, never output remapping state.
class RetainedPageIndex {
  readonly pages: PdfMutableObjectStore;
  readonly parents: PdfMutableObjectStore;
  readonly backing: PagedStorage;
  readonly indices: IntegerTable;
  readonly references: IntegerTable;
  private ready = false;
  constructor(readonly document: PdfRetainedDocument, storage: PdfIndexStorage, signal: AbortSignal, maximumDepth: number) {
    this.backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
    this.pages = new PdfMutableObjectStore(storage, { maxRecursionDepth: maximumDepth, signal });
    this.parents = new PdfMutableObjectStore(storage, { maxRecursionDepth: maximumDepth, signal });
    this.indices = new IntegerTable(this.backing);
    this.references = new IntegerTable(this.backing);
  }
  async load(checkpoint: () => Promise<void>) {
    if (this.ready) return;
    for await (const page of this.document.pages()) {
      await checkpoint();
      await this.pages.set({ objectNumber: page.index + 1, generationNumber: 0, value: page.dict });
      await this.references.set(BigInt(page.index), BigInt(page.reference?.objectNumber ?? 0));
      if (page.reference) await this.indices.set(BigInt(page.reference.objectNumber), BigInt(page.index));
    }
    this.ready = true;
  }
  async close() {
    const results = await Promise.allSettled([this.pages.close(), this.parents.close(), this.backing.close()]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
}

/** Consume each source completely before requesting the next. Callers may close
 * a yielded source when their source iterator resumes. Page/form lists and
 * source identities use caller backing; source dictionaries remain admitted
 * structural values. Metadata comes from the first source. */
export function createRetainedPageCopy(document: PdfRetainedDocument, indices: PdfRetainedPageIndices, storage: PdfIndexStorage, options?: CopyRetainedPageOptions): Promise<PdfRetainedPageCopy>;
export function createRetainedPageCopy(sources: Iterable<PdfRetainedPageSelection> | AsyncIterable<PdfRetainedPageSelection>, storage: PdfIndexStorage, options?: CopyRetainedPageOptions): Promise<PdfRetainedPageCopy>;
export async function createRetainedPageCopy(input: PdfRetainedDocument | Iterable<PdfRetainedPageSelection> | AsyncIterable<PdfRetainedPageSelection>,
  indicesOrStorage: PdfRetainedPageIndices | PdfIndexStorage, storageOrOptions?: PdfIndexStorage | CopyRetainedPageOptions,
  singleOptions: CopyRetainedPageOptions = {}): Promise<PdfRetainedPageCopy> {
  const single = "pages" in input;
  const storage = (single ? storageOrOptions : indicesOrStorage) as PdfIndexStorage;
  const options = single ? singleOptions : (storageOrOptions as CopyRetainedPageOptions | undefined) ?? {};
  const sources = single ? [{ document: input, indices: indicesOrStorage as PdfRetainedPageIndices }] : input;
  return createPageCopy(sources, storage, options, single);
}

async function createPageCopy(sources: Iterable<PdfRetainedPageSelection> | AsyncIterable<PdfRetainedPageSelection>, storage: PdfIndexStorage,
  options: CopyRetainedPageOptions, single: boolean, sharedIndex?: RetainedPageIndex): Promise<PdfRetainedPageCopy> {
  const maxPages = options.maxPages ?? Infinity;
  if (maxPages !== Infinity && (!Number.isSafeInteger(maxPages) || maxPages < 0)) throw new RangeError("Invalid PDF copy page limit");
  const signal = options.signal ?? new AbortController().signal, maximumDepth = options.maxRecursionDepth ?? Infinity;
  if (maximumDepth !== Infinity && (!Number.isSafeInteger(maximumDepth) || maximumDepth < 1)) throw new RangeError("Invalid PDF copy depth");
  const store = new PdfMutableObjectStore(storage, options), lists = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const attachments = options.includeAttachments ? new PdfMergeAttachments(storage, signal) : undefined;
  const labels = options.includePageLabels || options.selectPageLabels ? new PdfMergeLabels(storage, signal, maximumDepth) : undefined;
  const outlines = options.includeOutlines ? new PdfMergeOutlines(storage, signal, maximumDepth) : undefined;
  const pageReferences = new IntegerTable(lists);
  const formNames = new PdfNameIndex(storage, Infinity, signal);
  const trailer = cosDict({});
  let idArray: PdfCosArray | undefined;
  const catalog = cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) });
  type ReferenceList = { first: number; last: number; count: number };
  const pages: ReferenceList = { first: 0, last: 0, count: 0 }, formFields: ReferenceList = { first: 0, last: 0, count: 0 };
  let mayLinearize = options.linearize === true;
  let sourceVersion: string | undefined;
  let outputIntentMode: OutputIntentMergeMode = "first";
  let work = 0, pageCount = 0, copiedMetadata = options.metadata !== undefined || options.metadataSource !== undefined, formRef: ReturnType<typeof cosRef> | undefined;
  let hasInfo = options.metadata !== null;
  let opened: Promise<PdfRetainedDocument> | undefined, closing: Promise<void> | undefined;
  let indexed: RetainedPageIndex | undefined;
  async function closeIndex() {
    const previous = indexed; indexed = undefined;
    if (previous !== sharedIndex) await previous?.close();
  }
  async function indexPages(document: PdfRetainedDocument) {
    indexed ??= sharedIndex ?? new RetainedPageIndex(document, storage, signal, maximumDepth);
    await indexed.load(checkpoint);
  }
  function close(): Promise<void> {
    return closing ??= (async () => {
      const closed = await Promise.allSettled([opened?.then(document => document.close())]);
      const resources = await Promise.allSettled([store.close(), lists.close(), formNames.close(), closeIndex(), attachments?.close(), labels?.close(), outlines?.close()]);
      for (const result of [...closed, ...resources]) if (result.status === "rejected") throw result.reason;
    })();
  }
  function information(metadata: Readonly<Record<string, string>> = {}) {
    const info = cosDict({ Producer: cosString("@poe-code/pdf-ast") });
    for (const key of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"]) if (metadata[key]) dictSet(info, key, cosString(metadata[key]!));
    return info;
  }
  async function saveInformation(read: (key: string) => AsyncIterable<string>) {
    async function* body() {
      const encoder = new TextEncoder();
      yield encoder.encode("<<\n");
      for (const key of ["Producer", "Title", "Author", "Subject", "Keywords", "Creator"]) {
        let present = false, utf16 = false;
        for await (const part of read(key)) {
          await checkpoint(); present ||= part.length > 0;
          for (let at = 0; at < part.length; at += 2048) utf16 ||= cosString(part.slice(at, at + 2048)).format === "hex";
        }
        if (!present) {
          if (key === "Producer") yield encoder.encode("/Producer (@poe-code/pdf-ast)\n");
          continue;
        }
        yield encoder.encode(`/${key} ${utf16 ? "<FEFF" : "("}`);
        for await (const part of read(key)) for (let at = 0; at < part.length; at += 2048) {
          await checkpoint(); const text = part.slice(at, at + 2048);
          if (utf16) {
            let hex = ""; for (let index = 0; index < text.length; index++) hex += text.charCodeAt(index).toString(16).padStart(4, "0").toUpperCase();
            yield encoder.encode(hex);
          } else {
            const bytes = serializeCosNodeBytes(cosString(text)); yield bytes.subarray(1, bytes.length - 1);
          }
        }
        yield encoder.encode(utf16 ? ">\n" : ")\n");
      }
      yield encoder.encode(">>");
    }
    const source = await PdfFileSource.fromStream(storage.fs, storage.directory, body(), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal });
    let failed = false;
    try { await store.setSerializedValue({ objectNumber: 3, generationNumber: 0, body: { length: source.size, chunks: source.stream(0, source.size, signal) } }); }
    catch (error) { failed = true; throw error; }
    finally { await source.close().catch(error => { if (!failed) throw error; }); }
  }
  async function checkpoint(depth = 0) {
    signal.throwIfAborted(); if (depth > maximumDepth) throw new PdfError("E_LIMIT", "PDF page copy depth limit exceeded");
    if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted();
  }
  async function appendReference(list: ReferenceList, number: number) {
    const position = lists.allocate(16), bytes = new Uint8Array(16); new DataView(bytes.buffer).setFloat64(8, number); await lists.write(position, bytes);
    if (list.last) { const link = new Uint8Array(8); new DataView(link.buffer).setFloat64(0, position); await lists.write(list.last, link); }
    if (list === pages) await pageReferences?.set(BigInt(list.count), BigInt(number));
    list.first ||= position; list.last = position; list.count++;
  }
  async function* references(list: ReferenceList) {
    let position = list.first;
    while (position) {
      await checkpoint(); const bytes = await lists.read(position, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      position = view.getFloat64(0); yield cosRef(view.getFloat64(8));
    }
  }
  async function append(document: PdfRetainedDocument, pageIndices: PdfRetainedPageIndices, resourceState?: PdfRetainedPageSelection["resourceState"], pageDestination?: PdfRetainedPageSelection["pageDestination"], pageMap?: PdfRetainedPageSelection["pageMap"], copyCatalog = false, formState?: PdfRetainedPageSelection["formState"], layerState?: PdfRetainedPageSelection["layerState"], imageState?: PdfRetainedPageSelection["imageState"]) {
    const backing = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
    const sourcePages = new PdfMutableObjectStore(storage, { maxRecursionDepth: maximumDepth, signal });
    const fieldNames = new PdfNameIndex(storage, Infinity, signal);
    const memo = new IntegerTable(backing);
    const selectedFields = new Map<number, { reference: ReturnType<typeof cosRef>; dict: PdfCosDict }>(), reusedFields = new Set<number>();
    let firstSelection = 0, lastSelection = 0, sourceFailed = false;
    async function* selections() {
      let position = firstSelection;
      while (position) {
        await checkpoint();
        const bytes = await backing.read(position, 24), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        position = view.getFloat64(0); yield { index: view.getFloat64(8), objectNumber: view.getFloat64(16) };
      }
    }
    async function sourceValue(node: PdfCosNode | undefined) { return (await document.lookup(node))?.value; }
    async function buttonOptions(field: PdfCosDict) {
      const options = await sourceValue(dictGet(field, "Opt"));
      if (options?.kind !== "array") return;
      const steps = inheritedFieldSteps(field, "FT");
      let step = steps.next(), depth = 0;
      while (!step.done) { await checkpoint(++depth); step = steps.next(await sourceValue(step.value)); }
      if (step.value?.kind === "name" && step.value.decoded === "Btn") return options;
    }
    async function sourceParent(node: PdfCosNode | undefined) {
      if (node?.kind !== "ref") return sourceValue(node);
      const cached = await indexed!.parents.get(node.objectNumber);
      if (cached?.generationNumber === node.generationNumber) return cached.value;
      const value = await sourceValue(node);
      if (value?.kind === "dict") {
        // Inheritance never reads Kids. Retaining just these fields avoids
        // reparsing every sibling reference for each selected page and box.
        await indexed!.parents.set({ objectNumber: node.objectNumber, generationNumber: node.generationNumber,
          value: { kind: "dict", entries: value.entries.filter(entry => ["Parent", "Resources", "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox", "Rotate"].includes(entry.key.decoded)) } });
      }
      return value;
    }
    async function destination(node: PdfCosNode): Promise<PdfCosNode> {
      let value = await sourceValue(node);
      if (value?.kind !== "string" && value?.kind !== "name") return node;
      const name = value.kind === "string" ? decodePdfString(value) : value.decoded;
      const catalog = await sourceValue(document.crossReference.rootRef);
      if (catalog?.kind !== "dict") return node;
      const legacy = await sourceValue(dictGet(catalog, "Dests"));
      let target = legacy?.kind === "dict" ? dictGet(legacy, name) : undefined;
      if (!target) {
        const names = await sourceValue(dictGet(catalog, "Names"));
        if (names?.kind === "dict") target = await document.annotationNamedDestination(dictGet(names, "Dests"), name);
      }
      value = await sourceValue(target);
      if (value?.kind === "dict") value = await sourceValue(dictGet(value, "D"));
      return value?.kind === "array" ? value : node;
    }
    async function targetDict(node: PdfCosNode): Promise<PdfCosDict | undefined> {
      let depth = 0;
      while (node.kind === "ref") { await checkpoint(++depth); const value = await store.get(node.objectNumber); if (!value) return undefined; node = value.value; }
      return node.kind === "dict" ? node : undefined;
    }
    async function clone(node: PdfCosNode, depth = 0, content = false): Promise<PdfCosNode> {
      await checkpoint(depth);
      if (node.kind === "ref") {
        const entry = await document.crossReference.index.get(node.objectNumber, signal);
        if (!entry || entry.type === "free" || (entry.generationNumber ?? 0) !== node.generationNumber) return { kind: "null" };
        const sourceIndex = copyCatalog ? undefined : await indexed?.indices.get(BigInt(node.objectNumber));
        const found = await memo.get(BigInt(node.objectNumber)) ?? await layerState?.get(BigInt(node.objectNumber)) ?? await imageState?.get(BigInt(node.objectNumber)) ??
          (copyCatalog || sourceIndex !== undefined ? await pageMap?.get(BigInt(node.objectNumber)) : undefined) ??
          (sourceIndex === undefined ? undefined : 0n);
        if (found !== undefined) {
          if (found !== 0n) return cosRef(Number(found));
          const destination = sourceIndex === undefined ? undefined : await pageDestination?.(Number(sourceIndex));
          if (destination === undefined) return { kind: "null" };
          if (!Number.isSafeInteger(destination) || destination < 0 || destination >= maxPages) throw new RangeError("Invalid PDF page destination");
          let reference = await pageReferences.get(BigInt(destination));
          if (reference === undefined) {
            reference = BigInt((await store.allocate()).objectNumber);
            await pageReferences.set(BigInt(destination), reference);
          }
          return cosRef(Number(reference));
        }
        const original = await document.objects.get(node.objectNumber, node.generationNumber);
        if (!original) return { kind: "null" };
        const type = original.value.kind === "dict" ? dictGet(original.value, "Type") : undefined;
        if (copyCatalog && type?.kind === "name" && (type.decoded === "Page" || type.decoded === "Pages")) {
          await memo.set(BigInt(node.objectNumber), 0n);
          return { kind: "null" };
        }
        if (!original.stream && original.value.kind === "dict" && dictGet(original.value, "Linearized") !== undefined) mayLinearize = true;
        const reference = await store.allocate(); await memo.set(BigInt(node.objectNumber), BigInt(reference.objectNumber));
        if (type?.kind === "name" && ["OCG", "OCMD"].includes(type.decoded)) await layerState?.set(BigInt(node.objectNumber), BigInt(reference.objectNumber));
        if (pageMap && await pageMap.get(BigInt(node.objectNumber)) === undefined) await pageMap.set(BigInt(node.objectNumber), BigInt(reference.objectNumber));
        let originalValue = original.value;
        if (selectedFields.has(node.objectNumber) && originalValue.kind === "dict") {
          await formState!.set(BigInt(node.objectNumber), BigInt(reference.objectNumber));
          const kids = await sourceValue(dictGet(originalValue, "Kids"));
          if (kids?.kind === "array") {
            originalValue = { ...originalValue, entries: originalValue.entries.map(entry => ({ ...entry })) };
            const indices = kids.items.flatMap((kid, index) => kid.kind === "ref" && selectedFields.has(kid.objectNumber) ? [index] : []);
            dictSet(originalValue, "Kids", cosArray(indices.map(index => kids.items[index]!)));
            const options = await buttonOptions(originalValue);
            // Button exports belong to widget positions, not appearance names.
            if (options) dictSet(originalValue, "Opt", cosArray(indices.map(index => options.items[index] ?? { kind: "null" })));
          }
        }
        let value = await clone(originalValue, depth + 1, content);
        if (original.stream) {
          const filter = original.value.kind === "dict" && (options.uncompressStreams || options.compressStreams || options.normalizeContent)
            ? await sourceValue(dictGet(original.value, "Filter") ?? dictGet(original.value, "F")) : undefined;
          const filters = [];
          for (const item of filter?.kind === "array" ? filter.items : [filter]) filters.push(await sourceValue(item));
          const decodable = canDecodePdfFilters(filters, options.decodeLevel);
          const uncompress = options.uncompressStreams && decodable;
          const normalize = options.normalizeContent && !filters.some(item => item?.kind === "name" &&
            ["RunLengthDecode", "RL"].includes(item.decoded) && (options.decodeLevel === "none" || options.decodeLevel === "generalized"));
          let compress = options.compressStreams && !options.normalizeContent && value.kind === "dict" &&
            (!filter || decodable && !(filter?.kind === "name" && ["FlateDecode", "Fl"].includes(filter.decoded)));
          let decode = compress || uncompress || (normalize && (original.decoded || content));
          let input = document.objects.decodeStream(original.objectNumber, original.generationNumber, { raw: !decode, ...(options.decodeLevel === "all" ? { jpegStorage: storage } : {}) });
          // Only transformed streams need staging to discover their length.
          // Unchanged encoded bytes flow straight into the owned output store.
          let source: PdfFileSource | undefined;
          if (compress) {
            try { source = await stageDeflatedPdf(input, storage, signal, undefined, options.compressionLevel); }
            catch (error) {
              if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
              compress = decode = false;
              input = document.objects.decodeStream(original.objectNumber, original.generationNumber, { raw: true });
            }
          }
          if (!compress && (document.encryption || decode)) source = await PdfFileSource.fromStream(storage.fs, storage.directory, normalize && content ? normalizeContentChunks(input, storage, signal) : input, { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal });
          const length = source?.size ?? original.stream.end - original.stream.start;
          let streamFailed = false;
          try {
            if (compress && value.kind === "dict") {
              value = { ...value, entries: value.entries.filter(entry => !["Filter", "F", "DecodeParms", "DP", "Length"].includes(entry.key.decoded)) };
              dictSet(value, "Filter", cosName("FlateDecode")); dictSet(value, "Length", cosNumber(length));
            }
            if (decode && !compress && value.kind === "dict") {
              value = { ...value, entries: value.entries.filter(entry => !["Filter", "F", "DecodeParms", "DP", "Length"].includes(entry.key.decoded)) };
              dictSet(value, "Length", cosNumber(length));
            }
            await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value, stream: { ...(original.decoded ? { decoded: true } : {}), length, chunks: source ? source.stream(0, length, signal) : input } });
          }
          catch (error) { streamFailed = true; throw error; }
          finally { await source?.close().catch(error => { if (!streamFailed) throw error; }); }
        } else await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value });
        if (imageState && original.stream && original.value.kind === "dict") {
          const sharing = sharedImageSteps(original.value);
          let step = sharing.next();
          while (!step.done) { await checkpoint(); step = sharing.next(); }
          if (step.value) await imageState.set(BigInt(node.objectNumber), BigInt(reference.objectNumber));
        }
        return reference;
      }
      if (node.kind === "array") { const items = []; for (const item of node.items) items.push(await clone(item, depth + 1, content)); return cosArray(items); }
      if (node.kind === "dict") {
        const type = dictGet(node, "Type"), pageTree = type?.kind === "name" && (type.decoded === "Page" || type.decoded === "Pages");
        const action = await sourceValue(dictGet(node, "S"));
        const entries = [];
        for (const entry of node.entries) {
          if (pageTree && entry.key.decoded === "Parent") continue;
          const value = (formState || !(copyCatalog || options.preserveCatalog || pageMap)) && (entry.key.decoded === "Dest" || (entry.key.decoded === "D" && action?.kind === "name" && action.decoded === "GoTo")) ? await destination(entry.value) : entry.value;
          entries.push({ key: { ...entry.key }, value: await clone(value, depth + 1, pageTree && entry.key.decoded === "Contents") });
        }
        return { kind: "dict", entries };
      }
      return node;
    }
    try {
      if (indexed?.document !== document) await closeIndex();
      const sourceCatalog = await sourceValue(document.crossReference.rootRef);
      const sourceForm = sourceCatalog?.kind === "dict" ? await sourceValue(dictGet(sourceCatalog, "AcroForm")) : undefined;
      // PDFtk rebuilds AcroForms from selected widgets, intentionally omitting XFA.
      if (!options.omitXfa && !options.preserveCatalog && !formState && sourceForm?.kind === "dict" && dictGet(sourceForm, "XFA") && (await sourceValue(dictGet(sourceForm, "XFA")))?.kind !== "null") {
        throw new PdfError("E_CAPABILITY", "PDF page assembly with XFA forms is unsupported");
      }
      if (options.preserveCatalog || copyCatalog || pageMap) {
        await memo.set(BigInt(document.crossReference.rootRef.objectNumber), 1n);
        const sourceTree = sourceCatalog?.kind === "dict" ? dictGet(sourceCatalog, "Pages") : undefined;
        if (sourceTree?.kind === "ref") await memo.set(BigInt(sourceTree.objectNumber), 2n);
      }
      if (!copiedMetadata) {
        if (options.preserveInfo) {
          const trailerInfo = dictGet(document.crossReference.trailer, "Info");
          const info = await sourceValue(trailerInfo?.kind === "dict" ? trailerInfo : document.crossReference.infoRef);
          hasInfo = info?.kind === "dict";
          if (hasInfo) await store.set({ objectNumber: 3, generationNumber: 0, value: await clone(info!) });
        } else await saveInformation(key => document.streamInfoValue(key));
        copiedMetadata = true;
      }
      if (copyCatalog) {
        for (const [key, value] of Object.entries(applicationTrailer(document.crossReference.trailer))) {
          dictSet(trailer, key, await clone(value));
        }
        idArray = document.crossReference.idArray;
        if (sourceCatalog?.kind === "dict") for (const { key, value } of sourceCatalog.entries) {
          // Page assembly owns the page tree, selected forms and labels.
          if (["Type", "Pages", "AcroForm", "PageLabels"].includes(key.decoded) || (key.decoded === "OCProperties" && dictGet(catalog, "OCProperties"))) continue;
          dictSet(catalog, key.decoded, await clone(value));
        }
        return;
      }
      for await (const index of typeof pageIndices === "number" ? [pageIndices] : pageIndices) {
        await checkpoint();
        if (!Number.isSafeInteger(index) || index < 0 || index === Number.MAX_SAFE_INTEGER) throw new RangeError("Invalid PDF page index");
        if (pageCount >= maxPages) throw new PdfError("E_LIMIT", "PDF copied page limit exceeded");
        const reserved = await pageReferences.get(BigInt(pageCount));
        const ref = reserved === undefined ? await store.allocate() : cosRef(Number(reserved));
        await pageReferences.set(BigInt(pageCount), BigInt(ref.objectNumber));
        const position = backing.allocate(24), bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
        view.setFloat64(8, index); view.setFloat64(16, ref.objectNumber); await backing.write(position, bytes);
        if (lastSelection) { const link = new Uint8Array(8); new DataView(link.buffer).setFloat64(0, position); await backing.write(lastSelection, link); }
        firstSelection ||= position; lastSelection = position; pageCount++;
      }
      if (options.selectPageLabels && firstSelection) {
        async function* indices() { for await (const selection of selections()) yield selection.index; }
        await labels!.appendSelected(document, indices(), pages.count, options.selectPageLabels === "qpdf");
      }
      // Information-only selections need no page index. Catalog and form copying
      // still mark unselected page references so retained data cannot copy them.
      const needsPages = firstSelection || options.preserveCatalog || (sourceCatalog?.kind === "dict" &&
        (dictGet(sourceCatalog, "OCProperties") || dictGet(sourceCatalog, "AcroForm")));
      if (needsPages) await indexPages(document);
      for await (const selection of selections()) {
        const reference = await indexed?.references.get(BigInt(selection.index));
        if (reference === undefined) throw new PdfError("E_CAPABILITY", `Page index out of bounds: ${selection.index}`);
        await sourcePages.set((await indexed!.pages.get(selection.index + 1))!);
        if (reference > 0n) {
          // Destinations use the first copy, including earlier selection batches.
          // A global pageDestination resolver owns identities when supplied.
          if (!pageDestination && (await memo.get(reference) ?? await pageMap?.get(reference) ?? 0n) === 0n) await memo.set(reference, BigInt(selection.objectNumber));
          if (pageMap && await pageMap.get(reference) === undefined) await pageMap.set(reference, BigInt(selection.objectNumber));
        }
      }
      if (formState) {
        for await (const selection of selections()) {
          const page = (await sourcePages.get(selection.index + 1))!.value as PdfCosDict;
          const annots = await sourceValue(dictGet(page, "Annots"));
          for (const annot of annots?.kind === "array" ? annots.items : []) {
            const widget = await sourceValue(annot), subtype = widget?.kind === "dict" && dictGet(widget, "Subtype");
            if (!subtype || subtype.kind !== "name" || subtype.decoded !== "Widget") continue;
            let node: PdfCosNode | undefined = annot, depth = 0;
            while (node?.kind === "ref" && !selectedFields.has(node.objectNumber)) {
              await checkpoint(++depth);
              const field = await sourceValue(node); if (field?.kind !== "dict") break;
              selectedFields.set(node.objectNumber, { reference: node, dict: field });
              const previous = await formState.get(BigInt(node.objectNumber));
              if (previous !== undefined) { await memo.set(BigInt(node.objectNumber), previous); reusedFields.add(node.objectNumber); }
              node = dictGet(field, "Parent");
            }
          }
        }
      }
      for await (const selection of selections()) {
        const selected = { dict: (await sourcePages.get(selection.index + 1))!.value as PdfCosDict }, pageRef = cosRef(selection.objectNumber);
        if (!dictGet(selected.dict, "Resources") && await resourceState?.has(selection.index)) dictSet(selected.dict, "Resources", await sourceResources());
        const rotation = await options.pageRotation?.(document, selection.index);
        if (rotation !== undefined) {
          if (!Number.isSafeInteger(rotation) || rotation % 90 !== 0) throw new RangeError("Page rotation must be a multiple of 90 degrees");
          dictSet(selected.dict, "Rotate", cosNumber(((rotation % 360) + 360) % 360));
        }
        const page = await clone(selected.dict) as PdfCosDict;
        if (dictGet(page, "Linearized") !== undefined) mayLinearize = true;
        async function inherited(key: string): Promise<PdfCosNode | undefined> {
          let current: PdfCosDict | undefined = selected!.dict, depth = 0; const visited = new Set<number>();
          while (current) {
            await checkpoint(++depth); const node = dictGet(current, key); if (node) return sourceValue(node);
            const parent = dictGet(current, "Parent"); if (parent?.kind === "ref") { if (visited.has(parent.objectNumber)) break; visited.add(parent.objectNumber); }
            const value = await sourceParent(parent); current = value?.kind === "dict" ? value : undefined;
          }
          return undefined;
        }
        async function box(key: string): Promise<number[]> {
          const media = key === "MediaBox" || key === "CropBox"
            ? await inherited(key)
            : await sourceValue(dictGet(selected.dict, key));
          if (media?.kind === "array" && media.items.length >= 4) {
            const numbers = []; for (const item of media.items.slice(0, 4)) { const value = await sourceValue(item); if (value?.kind !== "number") break; numbers.push(value.value); }
            if (numbers.length === 4) return numbers;
          }
          if (key === "MediaBox") return [0, 0, 612, 792];
          return box(key === "CropBox" ? "MediaBox" : "CropBox");
        }
        const media = await box("MediaBox"), width = Math.abs(media[2]! - media[0]!), height = Math.abs(media[3]! - media[1]!);
        if (!dictGet(page, "MediaBox")) dictSet(page, "MediaBox", cosArray(media.map(value => cosNumber(value))));
        async function sourceResources(): Promise<PdfCosDict> {
          const source = await inherited("Resources"), entries = [];
          if (source?.kind === "dict") for (const entry of source.entries) {
            const value = await sourceValue(entry.value);
            entries.push({ key: { ...entry.key }, value: value?.kind === "dict" ? cosDict(Object.fromEntries(value.entries.map(item => [item.key.decoded, item.value]))) : entry.value });
          }
          return { kind: "dict", entries };
        }
        if (!dictGet(page, "Resources")) {
          const resources = await sourceResources();
          // PdfPage.getResourcesDict materializes this on the source. Repeated
          // selections then clone that dictionary in its updated entry order.
          dictSet(selected.dict, "Resources", resources);
          await sourcePages.set({ objectNumber: selection.index + 1, generationNumber: 0, value: selected.dict });
          await resourceState?.add(selection.index);
          dictSet(page, "Resources", await clone(resources));
        }
        if (!dictGet(page, "Rotate")) { const rotation = await inherited("Rotate"), value = rotation?.kind === "number" ? ((rotation.value % 360) + 360) % 360 : 0;
          if (value === 90 || value === 180 || value === 270) dictSet(page, "Rotate", cosNumber(value)); }
        for (const key of ["CropBox", "BleedBox", "TrimBox", "ArtBox"]) if (!dictGet(page, key)) {
          const value = await box(key); if (value[0] !== 0 || value[1] !== 0 || value[2] !== width || value[3] !== height) dictSet(page, key, cosArray(value.map(value => cosNumber(value))));
        }
        dictSet(page, "Parent", cosRef(2));
        const pageRotation = dictGet(page, "Rotate");
        const boxes = options.pageBoxes?.({ width, height }, selection.index, { mediaBox: [media[0]!, media[1]!, media[2]!, media[3]!], rotation: pageRotation?.kind === "number" ? pageRotation.value : 0 });
        for (const [key, value] of [["MediaBox", boxes?.mediaBox], ["CropBox", boxes?.cropBox]] as const) if (value) {
          if (value.length !== 4 || !value.every(Number.isFinite)) throw new RangeError("Invalid copied page box");
          dictSet(page, key, cosArray(value.map(coordinate => cosNumber(coordinate))));
        }
        if (boxes?.contentWrapper) {
          const refs = [];
          for (const text of boxes.contentWrapper) {
            const bytes = new TextEncoder().encode(text), ref = await store.allocate();
            await store.set({ objectNumber: ref.objectNumber, generationNumber: 0, value: cosDict({}), stream: { length: bytes.length, chunks: (async function* () { yield bytes; })() } });
            refs.push(ref);
          }
          let contents = dictGet(page, "Contents");
          if (contents?.kind === "ref") {
            const value = (await store.get(contents.objectNumber))?.value;
            if (value?.kind === "array") contents = value;
          }
          dictSet(page, "Contents", cosArray([refs[0]!, ...(contents?.kind === "array" ? contents.items : contents ? [contents] : []), refs[1]!]));
        }
        await store.set({ objectNumber: pageRef.objectNumber, generationNumber: 0, value: page });
      }
      const acro = sourceCatalog?.kind === "dict" ? await sourceValue(dictGet(sourceCatalog, "AcroForm")) : undefined;
      const fields = acro?.kind === "dict" ? await sourceValue(dictGet(acro, "Fields")) : undefined;
      async function hasCloned(node: PdfCosNode | undefined): Promise<boolean> {
        const seen = new PdfReferenceSet(storage, Infinity, signal); let failed = false;
        async function visit(node: PdfCosNode | undefined, depth: number): Promise<boolean> {
          await checkpoint(depth); if (!node) return false;
          if (node.kind === "ref") { const value = await memo.get(BigInt(node.objectNumber)); if (value !== undefined && value > 0n) return true; if (!await seen.add(node.objectNumber)) return false; }
          const value = await sourceValue(node), kids = value?.kind === "dict" ? await sourceValue(dictGet(value, "Kids")) : undefined;
          if (kids?.kind === "array") for (const child of kids.items) if (await visit(child, depth + 1)) return true;
          return false;
        }
        try { return await visit(node, 0); } catch (error) { failed = true; throw error; } finally { await seen.close().catch(error => { if (!failed) throw error; }); }
      }
      if (fields?.kind === "array" && acro?.kind === "dict") {
        if (formState && selectedFields.size) {
          if (await formState.get(0n) === undefined) {
            let collision = false;
            for (const root of fields.items) {
              const field = await sourceValue(root), name = field?.kind === "dict" && await sourceValue(dictGet(field, "T"));
              if (name && name.kind === "string") collision = !(await formNames.intern(decodePdfString(name))).added || collision;
            }
            let parent = 0;
            if (collision) {
              let prefix = 1;
              while (!(await formNames.intern(String(prefix))).added) { await checkpoint(); prefix++; }
              parent = (await store.allocate(cosDict({ T: cosString(String(prefix)), Kids: cosArray([]) }))).objectNumber;
              await appendReference(formFields, parent);
            }
            await formState.set(0n, BigInt(parent));
          }
          // A field can own widgets on several selected pages. Reuse that field,
          // adding only this page's children instead of renaming each widget.
          for (const { reference: original, dict: source } of selectedFields.values()) {
            const reference = await clone(original), target = await targetDict(reference);
            const kids = await sourceValue(dictGet(source, "Kids"));
            if (!target || kids?.kind !== "array") continue;
            const existing = dictGet(target, "Kids"), merged = existing?.kind === "array" ? [...existing.items] : [];
            const options = await buttonOptions(source), existingOptions = dictGet(target, "Opt");
            const mergedOptions = existingOptions?.kind === "array" ? [...existingOptions.items] : [];
            for (const [index, kid] of kids.items.entries()) {
              if (kid.kind !== "ref" || !selectedFields.has(kid.objectNumber)) continue;
              const child = await clone(kid);
              if (merged.some(item => item.kind === "ref" && child.kind === "ref" && item.objectNumber === child.objectNumber)) continue;
              merged.push(child);
              if (options) mergedOptions.push(await clone(options.items[index] ?? { kind: "null" }));
            }
            dictSet(target, "Kids", cosArray(merged));
            if (options) dictSet(target, "Opt", cosArray(mergedOptions));
            if (reference.kind === "ref") await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value: target });
          }
        }
        if (!formState) for (const field of fields.items) {
          const dict = await sourceValue(field), name = dict?.kind === "dict" && await sourceValue(dictGet(dict, "T"));
          if (name && name.kind === "string") await fieldNames.intern(decodePdfString(name));
        }
        let addedFields = false; const rootNumbers = new IntegerTable(backing);
        for (const field of fields.items) {
          if (formState && (field.kind !== "ref" || !selectedFields.has(field.objectNumber) || reusedFields.has(field.objectNumber))) continue;
          if (!await hasCloned(field)) continue; const cloned = await clone(field); if (cloned.kind !== "ref") continue;
          const dict = await targetDict(cloned), source = await sourceValue(field), sourceKids = source?.kind === "dict" ? await sourceValue(dictGet(source, "Kids")) : undefined;
          let kids = dict && dictGet(dict, "Kids"); if (kids?.kind === "ref") kids = (await store.get(kids.objectNumber))?.value;
          if (!formState && dict && kids?.kind === "array" && field.kind === "ref" && sourceKids?.kind === "array" && sourceKids.items.length === kids.items.length) {
            const filtered = []; for (let i = 0; i < kids.items.length; i++) if (await hasCloned(sourceKids.items[i])) filtered.push(kids.items[i]!);
            if (filtered.length) { dictSet(dict, "Kids", cosArray(filtered)); await store.set({ objectNumber: cloned.objectNumber, generationNumber: 0, value: dict }); }
          }
          if (await rootNumbers.get(BigInt(cloned.objectNumber)) === undefined) {
            await rootNumbers.set(BigInt(cloned.objectNumber), 1n);
            if (!formState && dict) {
              const name = await targetValue(dictGet(dict, "T"));
              if (name?.kind === "string") {
                const base = decodePdfString(name);
                if (!(await formNames.intern(base)).added) {
                  let suffix = 1;
                  while (!(await fieldNames.intern(`${base}+${suffix}`)).added || !(await formNames.intern(`${base}+${suffix}`)).added) { await checkpoint(); suffix++; }
                  dictSet(dict, "T", cosString(`${base}+${suffix}`));
                  await store.set({ objectNumber: cloned.objectNumber, generationNumber: 0, value: dict });
                }
              }
            }
            const parent = Number(await formState?.get(0n) ?? 0n);
            if (parent && dict) {
              const namespace = (await store.get(parent))!.value as PdfCosDict, children = dictGet(namespace, "Kids")!;
              if (children.kind !== "array") throw new Error("Invalid form namespace");
              children.items.push(cloned); dictSet(dict, "Parent", cosRef(parent));
              await store.set({ objectNumber: parent, generationNumber: 0, value: namespace });
              await store.set({ objectNumber: cloned.objectNumber, generationNumber: 0, value: dict });
            } else await appendReference(formFields, cloned.objectNumber);
            addedFields = true;
          }
        }
        if (addedFields) {
          const form = formRef ? (await store.get(formRef.objectNumber))!.value as PdfCosDict : cosDict({ Fields: cosArray([]) });
          if (!formRef) { formRef = await store.allocate(form); dictSet(catalog, "AcroForm", formRef); }
          const sigFlags = await sourceValue(dictGet(acro, "SigFlags")), existingFlags = dictGet(form, "SigFlags");
          if (sigFlags?.kind === "number") dictSet(form, "SigFlags", cosNumber(sigFlags.value | (existingFlags?.kind === "number" ? existingFlags.value : 0)));
          const needAppearances = await sourceValue(dictGet(acro, "NeedAppearances"));
          // Any copied source requiring regeneration makes it necessary for the combined form.
          if (needAppearances?.kind === "boolean" && (needAppearances.value || !dictGet(form, "NeedAppearances"))) {
            dictSet(form, "NeedAppearances", needAppearances);
          }
          await store.set({ objectNumber: formRef.objectNumber, generationNumber: 0, value: form });
        }
      }
      if (formRef && acro?.kind === "dict" && fields?.kind === "array") {
        const form = (await store.get(formRef.objectNumber))!.value as PdfCosDict;
        const dr = dictGet(acro, "DR"), cloned = dr ? await clone(dr) : undefined;
        async function resolveTarget(node: PdfCosNode | undefined): Promise<PdfCosNode | undefined> {
          let depth = 0;
          while (node?.kind === "ref") { await checkpoint(++depth); node = (await store.get(node.objectNumber))?.value; }
          return node;
        }
        const merge = mergeFormResourcesSteps(dictGet(form, "DR"), cloned);
        let step = merge.next();
        while (!step.done) { await checkpoint(); step = merge.next(await resolveTarget(step.value)); }
        const { resources, names } = step.value;
        if (resources.entries.length) dictSet(form, "DR", resources);
        const defaultAppearance = await sourceValue(dictGet(acro, "DA"));
        if (defaultAppearance?.kind === "string" && !dictGet(form, "DA")) dictSet(form, "DA", renameFormAppearance(defaultAppearance, names));
        await store.set({ objectNumber: formRef.objectNumber, generationNumber: 0, value: form });
        const seen = new Set<number>();
        async function copyDefaults(node: PdfCosNode, root: boolean, inheritedNames: typeof names, depth: number): Promise<void> {
          await checkpoint(depth);
          if (node.kind !== "ref" || seen.has(node.objectNumber) || (formState && !selectedFields.has(node.objectNumber))) return;
          seen.add(node.objectNumber);
          const number = await memo.get(BigInt(node.objectNumber));
          if (!number || number <= 0n) return;
          const source = await sourceValue(node), target = await targetDict(cosRef(Number(number)));
          if (source?.kind !== "dict" || !target) return;
          const localNames = new Map(inheritedNames), local = await sourceValue(dictGet(source, "DR"));
          for (const entry of local?.kind === "dict" ? local.entries : []) {
            const category = await sourceValue(entry.value), renamed = new Map(localNames.get(entry.key.decoded));
            for (const item of category?.kind === "dict" ? category.entries : []) renamed.delete(item.key.decoded);
            localNames.set(entry.key.decoded, renamed);
          }
          const da = await sourceValue(dictGet(source, "DA")) ?? (root ? defaultAppearance : undefined);
          if (da?.kind === "string") {
            dictSet(target, "DA", renameFormAppearance(da, localNames));
            await store.set({ objectNumber: Number(number), generationNumber: 0, value: target });
          }
          const kids = await sourceValue(dictGet(source, "Kids"));
          for (const kid of kids?.kind === "array" ? kids.items : []) await copyDefaults(kid, false, localNames, depth + 1);
        }
        for (const root of fields.items) await copyDefaults(root, true, names, 0);
      }

      if (options.preserveCatalog && acro?.kind === "dict") {
        const form = formRef ? (await store.get(formRef.objectNumber))!.value as PdfCosDict : cosDict({ Fields: cosArray([]) });
        if (!formRef) { formRef = await store.allocate(form); dictSet(catalog, "AcroForm", formRef); }
        for (const { key, value } of acro.entries) {
          if (key.decoded !== "Fields" && !dictGet(form, key.decoded)) dictSet(form, key.decoded, await clone(value));
        }
        await store.set({ objectNumber: formRef.objectNumber, generationNumber: 0, value: form });
      }

      // Each occurrence owns its annotation dictionaries, even without optional /P.
      // Navigation keeps its first target.
      // Widgets also copy their field ancestry, keeping appearance and value resources shared.
      const seenAnnotations = new IntegerTable(backing), fieldSuffixes = new IntegerTable(backing);
      async function targetValue(node: PdfCosNode | undefined): Promise<PdfCosNode | undefined> {
        let depth = 0;
        while (node?.kind === "ref") { await checkpoint(++depth); node = (await store.get(node.objectNumber))?.value; }
        return node;
      }
      for await (const root of references(formFields)) {
        const dict = await targetDict(root), name = dict && await targetValue(dictGet(dict, "T"));
        if (name?.kind === "string") await fieldNames.intern(decodePdfString(name));
      }
      for await (const selection of selections()) {
        const pageRef = cosRef(selection.objectNumber), page = (await store.get(selection.objectNumber))!.value as PdfCosDict;
        const annots = await targetValue(dictGet(page, "Annots"));
        if (annots?.kind !== "array") continue;
        const replacements = new Map<number, ReturnType<typeof cosRef>>();
        const items = [...annots.items];
        const fields = new Map<number, PdfCosDict>();
        for (const [index, annot] of items.entries()) {
          await checkpoint();
          const widget = await targetDict(annot), subtype = widget && dictGet(widget, "Subtype");
          if (widget && !(subtype?.kind === "name" && subtype.decoded === "Widget")) {
            const owned = { ...widget, entries: widget.entries.map(entry => ({ ...entry })) };
            if (dictGet(owned, "P")) dictSet(owned, "P", pageRef);
            if (annot.kind === "ref") {
              let reference = annot;
              if (await seenAnnotations.get(BigInt(annot.objectNumber)) !== undefined) {
                reference = await store.allocate(); replacements.set(annot.objectNumber, reference);
              } else await seenAnnotations.set(BigInt(annot.objectNumber), 1n);
              await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value: owned });
            } else items[index] = owned;
            continue;
          }
          if (!formRef || annot.kind !== "ref" || subtype?.kind !== "name" || subtype.decoded !== "Widget") continue;
          if (await seenAnnotations.get(BigInt(annot.objectNumber)) === undefined) {
            await seenAnnotations.set(BigInt(annot.objectNumber), 1n);
            dictSet(widget!, "P", pageRef);
            await store.set({ objectNumber: annot.objectNumber, generationNumber: 0, value: widget! });
            continue;
          }
          let node: PdfCosNode | undefined = annot, depth = 0;
          while (node?.kind === "ref" && !replacements.has(node.objectNumber)) {
            await checkpoint(++depth);
            const field = await targetDict(node);
            if (!field) break;
            replacements.set(node.objectNumber, await store.allocate());
            fields.set(node.objectNumber, field);
            node = dictGet(field, "Parent");
          }
        }
        for (const [number, original] of fields) {
          await checkpoint();
          const field = { ...original, entries: original.entries.map(entry => ({ ...entry })) };
          const parent = dictGet(field, "Parent"), kids = await targetValue(dictGet(field, "Kids"));
          if (parent?.kind === "ref" && replacements.has(parent.objectNumber)) dictSet(field, "Parent", replacements.get(parent.objectNumber)!);
          else {
            const name = await targetValue(dictGet(field, "T"));
            if (name?.kind === "string") {
              const base = decodePdfString(name);
              let suffix = Number(await fieldSuffixes.get(BigInt(number)) ?? 0n) + 1;
              while (!(await fieldNames.intern(`${base}+${suffix}`)).added) { await checkpoint(); suffix++; }
              await fieldSuffixes.set(BigInt(number), BigInt(suffix));
              dictSet(field, "T", cosString(`${base}+${suffix}`));
            }
            await appendReference(formFields, replacements.get(number)!.objectNumber);
          }
          if (kids?.kind === "array") dictSet(field, "Kids", cosArray(kids.items.flatMap(kid => kid.kind === "ref" && replacements.has(kid.objectNumber) ? [replacements.get(kid.objectNumber)!] : [])));
          const subtype = dictGet(field, "Subtype");
          if (subtype?.kind === "name" && subtype.decoded === "Widget") dictSet(field, "P", pageRef);
          await store.set({ objectNumber: replacements.get(number)!.objectNumber, generationNumber: 0, value: field });
        }
        // Resolve associations only after every annotation in this occurrence has an ID.
        if (replacements.size) for (const annot of items) {
          await checkpoint();
          const reference = annot.kind === "ref" ? replacements.get(annot.objectNumber) ?? annot : annot;
          const owned = await targetDict(reference), subtype = owned && dictGet(owned, "Subtype");
          if (!owned || (subtype?.kind === "name" && subtype.decoded === "Widget")) continue;
          let changed = false;
          for (const key of subtype?.kind === "name" && subtype.decoded === "Popup" ? ["Popup", "IRT", "Parent"] : ["Popup", "IRT"]) {
            const target = dictGet(owned, key);
            if (target?.kind === "ref" && replacements.has(target.objectNumber)) {
              dictSet(owned, key, replacements.get(target.objectNumber)!); changed = true;
            }
          }
          if (changed && reference.kind === "ref") await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value: owned });
        }
        if (replacements.size || items.some((item, index) => item !== annots.items[index])) {
          dictSet(page, "Annots", cosArray(items.map(annot => annot.kind === "ref" ? replacements.get(annot.objectNumber) ?? annot : annot)));
          await store.set({ objectNumber: pageRef.objectNumber, generationNumber: 0, value: page });
        }
      }
      if (options.includeStructure) {
        const structure = cosDict({}), memory = new PdfMemoryArena(storage.memoryBudget);
        try {
          for (const field of ["StructTreeRoot", "MarkInfo"]) {
            const value = sourceCatalog?.kind === "dict" && dictGet(sourceCatalog, field);
            if (value) dictSet(structure, field, await clone(value));
          }
          const pages = selections(), merge = mergeStructureSteps(catalog, structure);
          let step = merge.next();
          while (!step.done) {
            const request = step.value; await checkpoint(request.depth);
            memory.retain(256);
            if ("page" in request) { const page = await pages.next(); step = merge.next(page.done ? undefined : cosRef(page.value.objectNumber)); }
            else if ("read" in request) {
              let value = request.read, depth = request.depth;
              const seen = new Set<number>();
              while (value?.kind === "ref") {
                await checkpoint(++depth);
                if (seen.has(value.objectNumber)) throw new PdfError("E_CAPABILITY", "Cannot merge PDF structure: cyclic reference");
                seen.add(value.objectNumber); value = (await store.get(value.objectNumber))?.value;
              }
              memory.retain(value?.kind === "dict" ? value.entries.length * 64 : value?.kind === "array" ? value.items.length * 16 : 0);
              step = merge.next(value);
            } else {
              const reference = request.reference ?? await store.allocate();
              await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value: request.value });
              step = merge.next(reference);
            }
          }
        } finally { memory.close(); }
      }
      const optional = sourceCatalog?.kind === "dict" ? dictGet(sourceCatalog, "OCProperties") : undefined;
      if (optional && (single || firstSelection) && await layerState?.get(0n) === undefined) {
        const incoming = await clone(optional), previous = dictGet(catalog, "OCProperties");
        if (!previous) dictSet(catalog, "OCProperties", incoming);
        else {
          const memory = new PdfMemoryArena(storage.memoryBudget);
          try {
            const merge = mergeOptionalContentSteps(previous, incoming);
            let step = merge.next();
            while (!step.done) {
              await checkpoint(); memory.retain(256);
              let value = step.value, depth = 0;
              while (value?.kind === "ref") { await checkpoint(++depth); value = (await store.get(value.objectNumber))?.value; }
              memory.retain(value?.kind === "array" ? value.items.length * 64 : value?.kind === "dict" ? value.entries.length * 128 : 0);
              step = merge.next(value);
            }
            const reference = previous.kind === "ref" ? previous : await store.allocate();
            await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value: step.value });
            dictSet(catalog, "OCProperties", reference);
          } finally { memory.close(); }
        }
      }
      if (optional && firstSelection) await layerState?.set(0n, 1n);
      if (options.includeNames) {
        const memory = new PdfMemoryArena(storage.memoryBudget);
        try {
          const merge = mergeNamesSteps(catalog, sourceCatalog?.kind === "dict" ? dictGet(sourceCatalog, "Names") : undefined, !options.includeAttachments);
          let step = merge.next();
          while (!step.done) {
            const request = step.value;
            await checkpoint("depth" in request ? request.depth : 0); memory.retain(256);
            if ("copy" in request) step = merge.next(await clone(request.copy));
            else if ("write" in request) step = merge.next(await store.allocate(request.write));
            else {
              let value = request.read, depth = request.depth;
              if (request.source) value = await sourceValue(value);
              else while (value?.kind === "ref") { await checkpoint(++depth); value = (await store.get(value.objectNumber))?.value; }
              memory.retain(value?.kind === "array" ? value.items.length * 64 : value?.kind === "dict" ? value.entries.length * 128 : value?.kind === "string" ? value.bytes.length : 0);
              step = merge.next(value);
            }
          }
        } finally { memory.close(); }
      }
      if (options.includeOutputIntents) {
        const memory = new PdfMemoryArena(storage.memoryBudget);
        try {
          const merge = mergeOutputIntentsSteps(catalog, sourceCatalog?.kind === "dict" ? dictGet(sourceCatalog, "OutputIntents") : undefined, outputIntentMode);
          let step = merge.next();
          while (!step.done) {
            await checkpoint(); memory.retain(256);
            const request = step.value;
            if ("copy" in request) step = merge.next(await clone(request.copy));
            else if ("warning" in request) { await options.outputIntentWarning?.(request.warning); step = merge.next(); }
            else {
              let value = request.read, depth = 0;
              if (request.source) value = await sourceValue(value);
              else while (value?.kind === "ref") { await checkpoint(++depth); value = (await store.get(value.objectNumber))?.value; }
              memory.retain(value?.kind === "array" ? value.items.length * 64 : value?.kind === "dict" ? value.entries.length * 128 : 0);
              step = merge.next(value);
            }
          }
          outputIntentMode = step.value;
        } finally { memory.close(); }
      }
      if (options.preserveCatalog && sourceCatalog?.kind === "dict") {
        for (const { key, value } of sourceCatalog.entries) {
          if (["Type", "Catalog", "Pages", "AcroForm"].includes(key.decoded) || dictGet(catalog, key.decoded)) continue;
          dictSet(catalog, key.decoded, await clone(value));
        }
      }
      for await (const selection of selections()) {
        const page = (await store.get(selection.objectNumber))!.value as PdfCosDict;
        if (!await targetDict(dictGet(page, "Resources")!)) dictSet(page, "Resources", cosDict({}));
        dictSet(page, "Parent", cosRef(2));
        await store.set({ objectNumber: selection.objectNumber, generationNumber: 0, value: page });
        await appendReference(pages, selection.objectNumber);
      }
    } catch (error) { sourceFailed = true; throw error; }
    finally { const results = await Promise.allSettled([sourcePages.close(), fieldNames.close(), backing.close()]); if (!sourceFailed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason); }
  }
  const encoder = new TextEncoder();
  async function* dictionary(dict: PdfCosDict, field: string, values: ReferenceList) {
    yield encoder.encode("<<\n");
    for (const entry of dict.entries) {
      yield* serializeCosNodeChunks(entry.key, { chunkBytes: options.chunkBytes ?? 16384, maxRecursionDepth: maximumDepth, signal }, 1); yield encoder.encode(" ");
      if (entry.key.decoded === field) {
        if (values.count && maximumDepth < 2) throw new PdfError("E_LIMIT", "PDF page copy depth limit exceeded");
        yield encoder.encode("[ ");
        for await (const reference of references(values)) yield encoder.encode(`${reference.objectNumber} 0 R `);
        yield encoder.encode("]");
      } else yield* serializeCosNodeChunks(entry.value, { chunkBytes: options.chunkBytes ?? 16384, maxRecursionDepth: maximumDepth, signal }, 1);
      yield encoder.encode("\n");
    }
    yield encoder.encode(">>");
  }
  try {
    await store.allocate(catalog); await store.allocate(cosDict({ Type: cosName("Pages"), Count: cosNumber(0), Kids: cosArray([]) }));
    await store.allocate(options.metadata === null ? cosDict({}) : information(options.metadata));
    if (options.metadata !== null && options.metadataSource) await saveInformation(options.metadataSource);
    for await (const source of sources) {
      await checkpoint();
      sourceVersion ??= source.document.crossReference.version;
      const root = await source.document.lookup(source.document.crossReference.rootRef);
      const override = root?.value.kind === "dict" ? dictGet(root.value, "Version") : undefined;
      for (const version of [source.document.crossReference.version, override?.kind === "name" ? override.decoded : sourceVersion]) {
        if (Number(version) > Number(sourceVersion)) sourceVersion = version;
      }
      await attachments?.append(source.document);
      if (options.includePageLabels) await labels?.append(source.document, pageCount);
      await outlines?.append(source.document, pageCount);
      await append(source.document, source.indices, source.resourceState, source.pageDestination, source.pageMap, source.copyCatalog, source.formState, source.layerState, source.imageState);
    }
    await closeIndex();
    const articleMemory = new PdfMemoryArena(storage.memoryBudget);
    try {
      const repair = duplicateArticleSteps(catalog), selected = references(pages);
      let step = repair.next();
      while (!step.done) {
        const request = step.value; await checkpoint(); articleMemory.retain(256);
        if ("page" in request) { const page = await selected.next(); step = repair.next(page.done ? undefined : page.value); }
        else if ("read" in request) {
          let value = request.read, depth = 0;
          const seen = new Set<number>();
          while (value?.kind === "ref") {
            await checkpoint(++depth); articleMemory.retain(64);
            if (seen.has(value.objectNumber)) throw new PdfError("E_CAPABILITY", "Cyclic PDF article reference");
            seen.add(value.objectNumber); value = (await store.get(value.objectNumber))?.value;
          }
          articleMemory.retain(value?.kind === "dict" ? value.entries.length * 64 : value?.kind === "array" ? value.items.length * 16 : 0);
          step = repair.next(value);
        } else {
          const ref = request.reference ?? await store.allocate();
          await store.set({ objectNumber: ref.objectNumber, generationNumber: 0, value: request.value });
          step = repair.next(ref);
        }
      }
    } finally { articleMemory.close(); }
    if (!options.includeStructure) {
      const repairMemory = new PdfMemoryArena(storage.memoryBudget), structureOwners = new IntegerTable(lists);
      try {
        for await (const page of references(pages)) {
          const repair = duplicateStructureSteps(catalog, page);
          let step = repair.next();
          while (!step.done) {
            const request = step.value;
            await checkpoint(request.depth);
            repairMemory.retain(256);
            if ("key" in request) {
              const previous = await structureOwners.get(BigInt(request.key));
              if (previous === undefined) await structureOwners.set(BigInt(request.key), BigInt(request.page.objectNumber));
              step = repair.next(previous === undefined ? undefined : cosRef(Number(previous)));
            } else if ("read" in request) {
              let value = request.read, depth = request.depth;
              while (value?.kind === "ref") { await checkpoint(++depth); value = (await store.get(value.objectNumber))?.value; }
              step = repair.next(value);
            } else {
              const reference = request.reference ?? await store.allocate();
              await store.set({ objectNumber: reference.objectNumber, generationNumber: 0, value: request.value });
              step = repair.next(reference);
            }
          }
        }
      } finally { repairMemory.close(); }
      const keys = new IntegerTable(lists);
      for (const pruning of [pruneStructureSteps(catalog), pruneArticleSteps(catalog)]) {
        const pruningMemory = new PdfMemoryArena(storage.memoryBudget);
        try {
          let pruned = pruning.next();
          while (!pruned.done) {
            const request = pruned.value;
            await checkpoint(request.depth);
            if ("read" in request) {
              let value = request.read, depth = request.depth;
              while (value?.kind === "ref") { await checkpoint(++depth); value = (await store.get(value.objectNumber))?.value; }
              pruningMemory.retain(256 + (value?.kind === "dict" ? value.entries.length * 64 : value?.kind === "array" ? value.items.length * 16 : 0));
              pruned = pruning.next(value);
            } else if ("key" in request) {
              if (request.keep) await keys.set(BigInt(request.key), 1n);
              pruned = pruning.next(await keys.get(BigInt(request.key)) ? { kind: "boolean", value: true } : undefined);
            } else {
              await store.set({ objectNumber: request.reference.objectNumber, generationNumber: 0, value: request.value });
              pruned = pruning.next(request.reference);
            }
          }
        } finally { pruningMemory.close(); }
      }
    }
    await outlines?.finish(store, catalog, pageCount, async index => cosRef(Number(await pageReferences!.get(BigInt(index)))));
    const attachmentNames = await attachments?.finish(store, catalog);
    const pageLabels = await labels?.finish(store, catalog);
    if (options.version) dictDelete(catalog, "Version");
    await store.set({ objectNumber: 1, generationNumber: 0, value: catalog });
    const pageTree = cosDict({ Type: cosName("Pages"), Count: cosNumber(pageCount), Kids: cosArray([]) });
    if (pageLabels) await store.setSerializedValue(pageLabels);
    if (attachmentNames) await store.setSerializedValue(attachmentNames);
    async function saveList(number: number, dict: PdfCosDict, field: string, values: ReferenceList) {
      let length = 0; for await (const bytes of dictionary(dict, field, values)) length += bytes.length;
      await store.setSerializedValue({ objectNumber: number, generationNumber: 0, body: { length, chunks: dictionary(dict, field, values) } });
    }
    await saveList(2, pageTree, "Kids", pages);
    if (formRef) await saveList(formRef.objectNumber, (await store.get(formRef.objectNumber))!.value as PdfCosDict, "Fields", formFields);
    return {
      openDocument() {
        if (closing) return Promise.reject(new PdfError("E_CAPABILITY", "Retained page copy is closed"));
        return opened ??= PdfRetainedDocument.openStore(store, storage, { version: options.version ?? sourceVersion ?? "1.7", trailer, ...(idArray ? { idArray } : {}), rootRef: cosRef(1), ...(hasInfo ? { infoRef: cosRef(3) } : {}), pageReferences: () => references(pages), maxPages, maxRecursionDepth: maximumDepth, signal });
      },
      chunks() {
        const version = options.version ?? sourceVersion ?? "1.7";
        const configured = { ...options, version: options.objectStreams === "generate" && Number(version) < 1.5 ? "1.5" : version, trailer, idArray, rootRef: cosRef(1), ...(hasInfo ? { infoRef: cosRef(3) } : {}), signal };
        if (!options.qdf && options.objectStreams === "generate" && !options.normalizeContent && !mayLinearize) {
          return serializeRetainedObjectStreams(store, storage, configured, () => store.outputObjects(),
            () => serializeRetainedCosDocumentChunks({ ...configured, objects: store.outputObjects() }, storage));
        }
        return mayLinearize || options.qdf ? serializeLinearizedRetainedChunks(store, storage, configured, () => store.outputObjects(), [2, formRef?.objectNumber, attachmentNames?.objectNumber, pageLabels?.objectNumber].filter((number): number is number => number !== undefined))
          : serializeRetainedCosDocumentChunks({ ...configured, objects: store.outputObjects() }, storage);
      },
      close,
    };
  } catch (error) { await close().catch(() => {}); throw error; }
}

export function copyRetainedPagesChunks(document: PdfRetainedDocument, indices: PdfRetainedPageIndices, storage: PdfIndexStorage, options?: CopyRetainedPageOptions): AsyncGenerator<Uint8Array, void, void>;
export function copyRetainedPagesChunks(sources: Iterable<PdfRetainedPageSelection> | AsyncIterable<PdfRetainedPageSelection>, storage: PdfIndexStorage, options?: CopyRetainedPageOptions): AsyncGenerator<Uint8Array, void, void>;
export async function* copyRetainedPagesChunks(input: PdfRetainedDocument | Iterable<PdfRetainedPageSelection> | AsyncIterable<PdfRetainedPageSelection>,
  indicesOrStorage: PdfRetainedPageIndices | PdfIndexStorage, storageOrOptions?: PdfIndexStorage | CopyRetainedPageOptions,
  singleOptions: CopyRetainedPageOptions = {}): AsyncGenerator<Uint8Array, void, void> {
  const copy = "pages" in input
    ? await createRetainedPageCopy(input, indicesOrStorage as PdfRetainedPageIndices, storageOrOptions as PdfIndexStorage, singleOptions)
    : await createRetainedPageCopy(input, indicesOrStorage as PdfIndexStorage, storageOrOptions as CopyRetainedPageOptions | undefined);
  let failed = false;
  try { yield* copy.chunks(); }
  catch (error) { failed = true; throw error; }
  finally { await copy.close().catch(error => { if (!failed) throw error; }); }
}

export { copyRetainedPagesChunks as copyRetainedPageChunks };

/** Split selected pages into independent outputs using one scoped source index.
 * Consume each output before advancing; closing the iterator releases the index. */
export async function* splitRetainedPagesChunks(document: PdfRetainedDocument, indices: PdfRetainedPageIndices, storage: PdfIndexStorage,
  options: CopyRetainedPageOptions = {}): AsyncGenerator<{ index: number; chunks: AsyncGenerator<Uint8Array, void, void> }, void, void> {
  const signal = options.signal ?? new AbortController().signal;
  const index = new RetainedPageIndex(document, storage, signal, options.maxRecursionDepth ?? Infinity);
  let failed = false, outputBytes = 0;
  try {
    for await (const page of typeof indices === "number" ? [indices] : indices) {
      const copy = await createPageCopy([{ document, indices: page }], storage,
        { ...options, signal, maxOutputBytes: (options.maxOutputBytes ?? Infinity) - outputBytes }, true, index);
      let outputFailed = false;
      async function* chunks() {
        try { for await (const bytes of copy.chunks()) { outputBytes += bytes.length; yield bytes; } }
        catch (error) { outputFailed = failed = true; throw error; }
      }
      const output = chunks();
      try { yield { index: page, chunks: output }; }
      catch (error) { outputFailed = failed = true; throw error; }
      finally {
        try { await output.return(); }
        finally { await copy.close().catch(error => { if (!outputFailed) throw error; }); }
      }
    }
  } catch (error) { failed = true; throw error; }
  finally { await index.close().catch(error => { if (!failed) throw error; }); }
}
