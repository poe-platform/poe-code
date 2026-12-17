import { sharedImageSteps } from "./edit/shared-image.js";
import { mergeNamesSteps } from "./edit/merge-names.js";
import { mergeOutputIntentsSteps, type OutputIntentMergeMode, type PdfOutputIntentWarning } from "./edit/merge-output-intents.js";
import { mergeOptionalContentSteps } from "./edit/merge-optional-content.js";
import { pruneArticleSteps } from "./edit/prune-articles.js";
import { duplicateArticleSteps } from "./edit/duplicate-articles.js";
import { mergeStructureSteps } from "./edit/merge-structure.js";
import { pruneStructureSteps } from "./edit/prune-structure.js";
import { duplicateStructureSteps } from "./edit/duplicate-structure.js";
import { mergeFormResourcesSteps, renameFormAppearance } from "./edit/form-defaults.js";
import { applicationTrailer } from "./cos/application-trailer.js";
import { drainWork, drainWorkAsync } from "./work.js";
import { parseCosDocumentSteps } from "./cos/parser.js";
import { serializeCosDocumentSteps, serializeCosDocumentChunks, appendIncrementalRevisionChunks, type PdfOutputStorage, type SerializeCosOptions } from "./cos/writer.js";
import { encryptCosDocumentSteps, prepareEncryptedCosDocumentSteps } from "./cos/security.js";
import {
  cosArray,
  cosDict,
  cosName,
  cosNumber,
  cosRef,
  cosStream,
  cosString,
  decodePdfString,
  dictDelete,
  dictGet,
  dictSet,
  type PdfCosDict,
  type PdfCosNode,
  type PdfCosRef,
  type PdfCosString,
  type PdfDictEntry,
  type PdfExtractedPage,
  type PdfExtractedTable,
  type PdfIndirectObject,
  type PdfSemanticNode,
} from "./ast.js";
import {
  createStandardFontHandle,
  createTrueTypeFontHandle,
  PdfPage,
  type PdfFontHandle,
  type PdfImageHandle,
} from "./canvas.js";
import { applyPredictor, decodeFlate } from "./cos/filters.js";
import { discardUnreachableObjects } from "./cos/garbage-collection.js";
import { parseCosDocument, type ParseCosOptions, type ParsedCosDocument } from "./cos/parser.js";
import { type EncryptPdfOptions } from "./cos/security.js";
import { appendIncrementalRevision, serializeCosDocument } from "./cos/writer.js";
import { getDocumentFormFields, setDocumentFormField, type PdfFormFieldInfo } from "./edit/forms.js";
import { pruneUnusedResources } from "./edit/resources.js";
import { PdfError } from "./errors.js";
import { buildSemanticAstFromPages } from "./extract/semantic-ast.js";
import { formatExtractedPageText, type ExtractTextOptions } from "./extract/text.js";
import type { Standard14FontName } from "./fonts/standard14.js";
import { PdfMemoryArena } from "./memory-budget.js";
import { decodePng } from "./render/raster.js";
import { parseTrueTypeFont } from "./fonts/truetype.js";
import { renderDisplayListToBitmap, renderDisplayListToPng, type RenderToPngOptions, type RgbaBitmap } from "./render/raster.js";

export interface SavePdfOptions {
  /** Fully rewrite only objects reachable from the output trailer and pages. */
  readonly removeUnreferencedObjects?: boolean | undefined;
  readonly linearize?: boolean | undefined;
  readonly normalizeContent?: boolean | undefined;
  readonly compressionLevel?: number | undefined;
  readonly decodeLevel?: SerializeCosOptions["decodeLevel"];
  readonly qdf?: boolean | undefined;
  readonly objectStreams?: "preserve" | "disable" | "generate" | undefined;
  readonly incremental?: boolean | undefined;
  readonly encrypt?: EncryptPdfOptions | undefined;
}

export interface SavePdfStreamOptions extends SavePdfOptions {
  readonly chunkBytes?: number | undefined;
  readonly maxOutputBytes?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface PdfMetadataInfo {
  readonly title?: string | undefined;
  readonly author?: string | undefined;
  readonly subject?: string | undefined;
  readonly keywords?: string | undefined;
  readonly creator?: string | undefined;
  readonly producer?: string | undefined;
}

const metadataFields = [
  ["title", "Title"], ["author", "Author"], ["subject", "Subject"],
  ["keywords", "Keywords"], ["creator", "Creator"], ["producer", "Producer"],
] as const;

function collectLeafPages(
  cosDoc: ParsedCosDocument,
  nodeRefOrDict: PdfCosNode | undefined,
  out: Array<{ ref: PdfCosRef; dict: PdfCosDict }> = [],
  visited = new Set<number>()
): Array<{ ref: PdfCosRef; dict: PdfCosDict }> {
  if (!nodeRefOrDict) return out;
  let currentRef: PdfCosRef | undefined;
  if (nodeRefOrDict.kind === "ref") {
    currentRef = nodeRefOrDict;
  }
  const dict = cosDoc.resolveDict(nodeRefOrDict);
  if (!dict) return out;
  const typeNode = cosDoc.resolve(dictGet(dict, "Type"));
  const typeName = typeNode?.kind === "name" ? typeNode.decoded : "";
  const kidsArr = cosDoc.resolveArray(dictGet(dict, "Kids"));
  if (typeName === "Pages" || kidsArr) {
    // Only branches can cycle; repeated leaves are separate page occurrences.
    if (currentRef) {
      if (visited.has(currentRef.objectNumber)) return out;
      visited.add(currentRef.objectNumber);
    }
    if (kidsArr) {
      for (const kid of kidsArr.items) {
        collectLeafPages(cosDoc, kid, out, visited);
      }
    }
  } else if (typeName === "Page" || dictGet(dict, "MediaBox") || dictGet(dict, "Contents")) {
    const ref = currentRef ?? cosDoc.allocateObject(dict);
    out.push({ ref, dict });
  }
  return out;
}

export class PdfDocument {
  private outputIntentMode: OutputIntentMergeMode = "first";
  readonly cos: ParsedCosDocument;
  private pages: PdfPage[] = [];
  private readonly originalVersion: string;

  private constructor(cos: ParsedCosDocument) {
    this.cos = cos;
    this.originalVersion = cos.version;
    this.rebuildPagesList();
  }

  static create(options: Pick<ParseCosOptions, "memoryBudget"> = {}): PdfDocument {
    options.memoryBudget?.reserve(4096);
    const catalog = cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) });
    const pages = cosDict({ Type: cosName("Pages"), Count: cosNumber(0), Kids: cosArray([]) });
    const info = cosDict({ Producer: cosString("@poe-code/pdf-ast") });
    const rawBytes = serializeCosDocument({
      memory: options.memoryBudget ? new PdfMemoryArena(options.memoryBudget) : undefined,
      objects: [
        { objectNumber: 1, generationNumber: 0, value: catalog },
        { objectNumber: 2, generationNumber: 0, value: pages },
        { objectNumber: 3, generationNumber: 0, value: info },
      ],
      rootRef: cosRef(1),
      infoRef: cosRef(3),
    });
    return new PdfDocument(parseCosDocument(rawBytes, options));
  }

  static *loadSteps(bytes: Uint8Array, options?: ParseCosOptions): Generator<void, PdfDocument, void> {
    yield;


    return new PdfDocument(
      (yield* parseCosDocumentSteps(bytes, {
        ...options,
        recovery: options?.recovery ?? "repair",
      }))
    );
  }

  static load(bytes: Uint8Array, options?: ParseCosOptions): PdfDocument {
    return drainWork(PdfDocument.loadSteps(bytes, options));
  }

  private rebuildPagesList(): void {
    const catalog = this.cos.resolveDict(this.cos.rootRef);
    const pagesNode = catalog ? dictGet(catalog, "Pages") : undefined;
    const leaves = collectLeafPages(this.cos, pagesNode);
    this.pages = leaves.map((leaf, idx) => new PdfPage(this.cos, leaf.ref, leaf.dict, idx));
  }

  private syncPageTree(): void {
    const catalog = this.cos.resolveDict(this.cos.rootRef);
    if (!catalog) return;
    let pagesRef = dictGet(catalog, "Pages");
    let pagesDict = this.cos.resolveDict(pagesRef);
    if (!pagesDict || pagesRef?.kind !== "ref") {
      pagesDict = cosDict({ Type: cosName("Pages"), Count: cosNumber(0), Kids: cosArray([]) });
      pagesRef = this.cos.allocateObject(pagesDict);
      dictSet(catalog, "Pages", pagesRef);
    }
    this.pages.forEach((p, idx) => {
      p.materializeInheritedAttributes();
      p.index = idx;
      dictSet(p.pageDict, "Parent", pagesRef!);
    });
    if (this.cos.requiresFullRewrite) dictDelete(pagesDict, "Resources");
    dictSet(pagesDict, "Kids", cosArray(this.pages.map(p => p.pageRef)));
    dictSet(pagesDict, "Count", cosNumber(this.pages.length));
  }

  get pageCount(): number {
    return this.pages.length;
  }

  getPageCount(): number {
    return this.pages.length;
  }

  get version(): string {
    return this.cos.version;
  }

  getVersion(): string {
    return this.cos.version;
  }

  setVersion(version: string): void {
    this.cos.version = version;
  }

  addPage(size?: readonly [number, number] | { readonly width: number; readonly height: number }): PdfPage {
    const resolved: readonly [number, number] = size
      ? "width" in size
        ? [size.width, size.height]
        : [size[0], size[1]]
      : [612, 792];
    return this.addPageWithSize(resolved);
  }

  getPages(): readonly PdfPage[] {
    return this.pages;
  }

  getPage(index: number): PdfPage {
    const p = this.pages[index];
    if (!p) {
      throw new PdfError("E_CAPABILITY", `Page index out of bounds: ${index}`);
    }
    return p;
  }

  private addPageWithSize(size: readonly [number, number] = [612, 792]): PdfPage {
    return this.insertPage(this.pages.length, size);
  }

  insertPage(index: number, size: readonly [number, number] = [612, 792]): PdfPage {
    const catalog = this.cos.resolveDict(this.cos.rootRef);
    const pagesRef = catalog ? dictGet(catalog, "Pages") : undefined;
    const contentStreamRef = this.cos.allocateObject(cosStream(new Uint8Array(0), { compress: true, memory: this.cos.memory }));
    const pageDict = cosDict({
      Type: cosName("Page"),
      Parent: pagesRef?.kind === "ref" ? pagesRef : undefined,
      MediaBox: cosArray([cosNumber(0), cosNumber(0), cosNumber(size[0]), cosNumber(size[1])]),
      Resources: cosDict({ Font: cosDict({}) }),
      Contents: contentStreamRef,
    });
    const pageRef = this.cos.allocateObject(pageDict);
    const page = new PdfPage(this.cos, pageRef, pageDict, index);
    this.pages.splice(index, 0, page);
    this.syncPageTree();
    return page;
  }

  removePage(index: number): void {
    if (index < 0 || index >= this.pages.length) {
      throw new PdfError("E_CAPABILITY", `Page index out of bounds: ${index}`);
    }
    this.pages.splice(index, 1);
    this.syncPageTree();
  }

  *copyPagesFromSteps(sourceDoc: PdfDocument, indices: readonly number[], options: {
    /** Collect first copied object identities across batches for later catalog copying. */
    pageMap?: Map<number, PdfCosRef>;
    /** Reserved output page identities for a cross-batch assembly. */
    pageReferences?: readonly PdfCosRef[];
    pageDestination?: (index: number) => PdfCosRef | undefined;
    /** PDFtk field identities for one source occurrence; key zero is its namespace. */
    formState?: Map<number, PdfCosRef>;
    /** Source layer identities across batches; key zero marks its imported registry. */
    layerState?: Map<number, PdfCosRef>;
    /** Immutable source image identities shared across selection batches. */
    imageState?: Map<number, PdfCosRef>;
    /** Copy source catalog and application trailer entries using the selected page identities. */
    copyCatalog?: boolean;
    /** Preserve the complete source Info dictionary, including indirect values. */
    preserveInfo?: boolean;
    /** Preserve source catalog entries when extracting pages, retaining the selected form fields. */
    preserveCatalog?: boolean;
    /** Merge catalog name trees using copied page identities. */
    includeNames?: boolean;
    /** Preserve first-source output intents whose identifiers occur in later sources. */
    includeOutputIntents?: boolean;
    outputIntentWarning?: (warning: PdfOutputIntentWarning) => void;
    /** Merge logical structure for a complete input occurrence. */
    includeStructure?: boolean;
    /** Allow page assembly to omit source XFA forms without interpreting their packets. */
    omitXfa?: boolean;
  } = {}): Generator<void, PdfPage[], void> {
    const sourceCatalog = sourceDoc.cos.resolveDict(sourceDoc.cos.rootRef);
    const sourceForm = sourceCatalog && sourceDoc.cos.resolveDict(dictGet(sourceCatalog, "AcroForm"));
    // PDFtk rebuilds AcroForms from selected widgets, intentionally omitting XFA.
    if (!options.omitXfa && !options.preserveCatalog && !options.formState && sourceForm && dictGet(sourceForm, "XFA") && sourceDoc.cos.resolve(dictGet(sourceForm, "XFA"))?.kind !== "null") {
      throw new PdfError("E_CAPABILITY", "PDF page assembly with XFA forms is unsupported");
    }
    function* repairStructure(this: PdfDocument): Generator<void, void, void> {
      const target = this.cos.resolveDict(this.cos.rootRef)!;
      const articles = duplicateArticleSteps(target), pages = this.pages.values();
      let article = articles.next();
      while (!article.done) {
        yield;
        const request = article.value;
        this.cos.memory?.retain(256);
        if ("page" in request) article = articles.next(pages.next().value?.ref);
        else if ("read" in request) {
          const value = this.cos.resolve(request.read);
          this.cos.memory?.retain(value?.kind === "dict" ? value.entries.length * 64 : value?.kind === "array" ? value.items.length * 16 : 0);
          article = articles.next(value);
        } else {
          const ref = request.reference ?? this.cos.allocateObject(request.value);
          if (request.reference) this.cos.setObject(ref.objectNumber, request.value, 0);
          article = articles.next(ref);
        }
      }
      const owners = new Map<number, PdfCosRef>();
      for (const page of this.pages) {
        const repair = duplicateStructureSteps(target, page.ref);
        let step = repair.next();
        while (!step.done) {
          yield;
          const request = step.value;
          this.cos.memory?.retain(256);
          if ("key" in request) {
            const previous = owners.get(request.key);
            if (!previous) owners.set(request.key, request.page);
            step = repair.next(previous);
          } else if ("read" in request) step = repair.next(this.cos.resolve(request.read));
          else {
            const ref = request.reference ?? this.cos.allocateObject(request.value);
            if (request.reference) this.cos.setObject(ref.objectNumber, request.value, 0);
            step = repair.next(ref);
          }
        }
      }
    }
    function* cloneItems(items: readonly PdfCosNode[]): Generator<void, PdfCosNode[], void> {
      const result: PdfCosNode[] = [];
      for (const item of items) result.push(yield* cloneNode(item));
      return result;
    }

    yield;
    let work = 0;

    const memo = new Map<number, PdfCosRef>(options.copyCatalog ? options.pageMap : undefined);
    if (options.preserveCatalog || options.copyCatalog || options.pageMap) {
      memo.set(sourceDoc.cos.rootRef!.objectNumber, this.cos.rootRef!);
      const sourcePages = dictGet(sourceDoc.cos.resolveDict(sourceDoc.cos.rootRef)!, "Pages");
      const targetPages = dictGet(this.cos.resolveDict(this.cos.rootRef)!, "Pages");
      if (sourcePages?.kind === "ref" && targetPages?.kind === "ref") memo.set(sourcePages.objectNumber, targetPages);
    }
    const sourcePageObjNums = new Map<number, number>();
    for (let i = 0; i < sourceDoc.getPageCount(); i++) {
      if (++work % 16 === 0) yield;

      const number = sourceDoc.getPage(i).ref.objectNumber;
      sourcePageObjNums.set(number, i);
      const previous = options.pageMap?.get(number);
      if (previous) memo.set(number, previous);
    }

    // Like pypdf's _add_page, give every occurrence its own page dictionary
    // while retaining shared indirect resources below the page.
    const targetPageRefs: PdfCosRef[] = [];
    for (const idx of indices) {
      if (++work % 16 === 0) yield;

      const srcPage = sourceDoc.getPage(idx);
      const pageRef = options.pageReferences?.[targetPageRefs.length] ?? this.cos.allocateObject({ kind: "null" });
      targetPageRefs.push(pageRef);
      if (!memo.has(srcPage.ref.objectNumber)) memo.set(srcPage.ref.objectNumber, pageRef);
    }

    const selectedFields = new Map<number, { reference: PdfCosRef; dict: PdfCosDict }>(), reusedFields = new Set<number>();
    if (options.formState) for (const index of indices) {
      const annots = sourceDoc.cos.resolveArray(dictGet(sourceDoc.getPage(index).pageDict, "Annots"));
      for (const annot of annots?.items ?? []) {
        const widget = sourceDoc.cos.resolveDict(annot), subtype = widget && dictGet(widget, "Subtype");
        if (subtype?.kind !== "name" || subtype.decoded !== "Widget") continue;
        let node: PdfCosNode | undefined = annot;
        while (node?.kind === "ref" && !selectedFields.has(node.objectNumber)) {
          if (++work % 16 === 0) yield;
          const field = sourceDoc.cos.resolveDict(node); if (!field) break;
          selectedFields.set(node.objectNumber, { reference: node, dict: field });
          const previous = options.formState.get(node.objectNumber);
          if (previous) { memo.set(node.objectNumber, previous); reusedFields.add(node.objectNumber); }
          node = dictGet(field, "Parent");
        }
      }
    }

    const cloneNode = function* (this: PdfDocument, node: PdfCosNode): Generator<void, PdfCosNode, void> {
      this.cos.memory?.retain(256 + (node.kind === "stream" ? node.rawBytes.length + (node.decodedBytes?.length ?? 0) : node.kind === "string" ? node.bytes.length : node.kind === "name" ? node.rawBytes.length : 0));
      if (++work % 16 === 0) yield;

      if (node.kind === "ref") {
        const original = sourceDoc.cos.objects.get(node.objectNumber);
        if (!original || original.generationNumber !== node.generationNumber) return { kind: "null" };
        if (options.pageDestination && sourcePageObjNums.has(node.objectNumber)) {
          return options.pageDestination(sourcePageObjNums.get(node.objectNumber)!) ?? { kind: "null" };
        }
        const existing = memo.get(node.objectNumber) ?? options.layerState?.get(node.objectNumber) ?? options.imageState?.get(node.objectNumber);
        if (existing) return existing;
        if (sourcePageObjNums.has(node.objectNumber)) {
          return { kind: "null" };
        }
        let target = original.value;
        const type = target.kind === "dict" ? dictGet(target, "Type") : undefined;
        if (options.copyCatalog && type?.kind === "name" && type.decoded === "Pages") return { kind: "null" };
        // Reserve object number first to handle cycles (e.g. Parent pointers)
        const placeholderRef = this.cos.allocateObject({ kind: "null" });
        memo.set(node.objectNumber, placeholderRef);
        if (type?.kind === "name" && ["OCG", "OCMD"].includes(type.decoded)) options.layerState?.set(node.objectNumber, placeholderRef);
        if (options.pageMap && !options.pageMap.has(node.objectNumber)) options.pageMap.set(node.objectNumber, placeholderRef);
        if (selectedFields.has(node.objectNumber) && target.kind === "dict") {
          options.formState!.set(node.objectNumber, placeholderRef);
          const kids = sourceDoc.cos.resolveArray(dictGet(target, "Kids"));
          if (kids) {
            target = { ...target, entries: target.entries.map(entry => ({ ...entry })) };
            dictSet(target, "Kids", cosArray(kids.items.filter(kid => kid.kind === "ref" && selectedFields.has(kid.objectNumber))));
          }
        }
        const clonedTarget = (yield* cloneNode(target));
        this.cos.setObject(placeholderRef.objectNumber, clonedTarget, 0);
        if (options.imageState && target.kind === "stream" && (yield* sharedImageSteps(target.dict))) {
          this.cos.memory?.retain(64);
          options.imageState.set(node.objectNumber, placeholderRef);
        }
        return placeholderRef;
      }
      if (node.kind === "array") {
        return cosArray(yield* cloneItems(node.items));
      }
      if (node.kind === "dict") {
        const typeEntry = dictGet(node, "Type"), action = sourceDoc.cos.resolve(dictGet(node, "S"));
        const isPageTreeNode =
          typeEntry?.kind === "name" &&
          (typeEntry.decoded === "Page" || typeEntry.decoded === "Pages");
        const newEntries: PdfDictEntry[] = [];
        for (const entry of node.entries) {
          if (isPageTreeNode && entry.key.decoded === "Parent") continue;
          newEntries.push({
            key: { ...entry.key },
            value: (yield* cloneNode((options.formState || !(options.copyCatalog || options.preserveCatalog || options.pageMap)) && (entry.key.decoded === "Dest" || (entry.key.decoded === "D" && action?.kind === "name" && action.decoded === "GoTo"))
              ? resolveDestination(sourceDoc, entry.value) ?? entry.value : entry.value)),
          });
        }
        return { kind: "dict", entries: newEntries };
      }
      if (node.kind === "stream") {
        const clonedDict = (yield* cloneNode(node.dict)) as PdfCosDict;
        return {
          kind: "stream",
          dict: clonedDict,
          rawBytes: new Uint8Array(node.rawBytes),
          decodedBytes: node.decodedBytes ? new Uint8Array(node.decodedBytes) : undefined,
        };
      }
      return node;
    }.bind(this);

    if (options.preserveInfo) {
      const info = sourceDoc.cos.resolveDict(sourceDoc.cos.infoRef);
      if (info) {
        this.ensureInfoDict();
        this.cos.setObject(this.cos.infoRef!.objectNumber, yield* cloneNode(info), 0);
      } else this.cos.infoRef = undefined;
    }

    const prune = function* (document: PdfDocument, catalog: PdfCosDict): Generator<void, void, void> {
      const keys = new Set<number>();
      for (const repair of [pruneStructureSteps(catalog), pruneArticleSteps(catalog)]) {
        let step = repair.next();
        while (!step.done) {
          yield;
          const request = step.value;
          if (request.depth > 128) throw new PdfError("E_LIMIT", "PDF structure depth limit exceeded");
          if ("read" in request) {
            const value = document.cos.resolve(request.read);
            document.cos.memory?.retain(256 + (value?.kind === "dict" ? value.entries.length * 64 : value?.kind === "array" ? value.items.length * 16 : 0));
            step = repair.next(value);
          } else if ("key" in request) {
            if (request.keep && !keys.has(request.key)) { document.cos.memory?.retain(32); keys.add(request.key); }
            step = repair.next(keys.has(request.key) ? { kind: "boolean", value: true } : undefined);
          } else {
            document.cos.setObject(request.reference.objectNumber, request.value, 0);
            step = repair.next(request.reference);
          }
        }
      }
    };

    if (options.copyCatalog) {
      this.cos.trailer ??= cosDict({});
      for (const [key, value] of Object.entries(applicationTrailer(sourceDoc.cos.trailer))) {
        dictSet(this.cos.trailer, key, yield* cloneNode(value));
      }
      this.cos.idArray = sourceDoc.cos.idArray;
      const source = sourceDoc.cos.resolveDict(sourceDoc.cos.rootRef)!;
      const target = this.cos.resolveDict(this.cos.rootRef)!;
      for (const { key, value } of source.entries) {
        // Page assembly owns the page tree, selected forms and labels.
        if (["Type", "Pages", "AcroForm", "PageLabels"].includes(key.decoded) || (key.decoded === "OCProperties" && dictGet(target, "OCProperties"))) continue;
        dictSet(target, key.decoded, yield* cloneNode(value));
      }
      yield* repairStructure.call(this);
      yield* prune(this, target);
      return [];
    }

    const copiedPages: PdfPage[] = [];
    for (const [position, idx] of indices.entries()) {
      if (++work % 16 === 0) yield;
      const srcPage = sourceDoc.getPage(idx);
      const clonedPageDict = (yield* cloneNode(srcPage.pageDict)) as PdfCosDict;
      const size = srcPage.getSize();
      if (!dictGet(clonedPageDict, "MediaBox")) {
        dictSet(
          clonedPageDict,
          "MediaBox",
          cosArray(srcPage.getMediaBox().map(value => cosNumber(value)))
        );
      }
      if (!dictGet(clonedPageDict, "Resources")) {
        dictSet(clonedPageDict, "Resources", (yield* cloneNode(srcPage.getResourcesDict())));
      }
      if (!dictGet(clonedPageDict, "Rotate") && srcPage.getRotation() !== 0) {
        dictSet(clonedPageDict, "Rotate", cosNumber(srcPage.getRotation()));
      }
      const inheritedBoxKeys = ["CropBox", "BleedBox", "TrimBox", "ArtBox"] as const;
      for (const boxKey of inheritedBoxKeys) {
        if (++work % 16 === 0) yield;

        if (!dictGet(clonedPageDict, boxKey)) {
          const boxVal =
            boxKey === "CropBox"
              ? srcPage.getCropBox()
              : boxKey === "BleedBox"
                ? srcPage.getBleedBox()
                : boxKey === "TrimBox"
                  ? srcPage.getTrimBox()
                  : srcPage.getArtBox();
          if (
            boxVal[0] !== 0 ||
            boxVal[1] !== 0 ||
            boxVal[2] !== size.width ||
            boxVal[3] !== size.height
          ) {
            dictSet(
              clonedPageDict,
              boxKey,
              cosArray([
                cosNumber(boxVal[0]),
                cosNumber(boxVal[1]),
                cosNumber(boxVal[2]),
                cosNumber(boxVal[3]),
              ])
            );
          }
        }
      }
      const pageRef = targetPageRefs[position]!;
      if (options.pageMap && !options.pageMap.has(srcPage.ref.objectNumber)) options.pageMap.set(srcPage.ref.objectNumber, pageRef);
      this.cos.setObject(pageRef.objectNumber, clonedPageDict, 0);
      const newPage = new PdfPage(this.cos, pageRef, clonedPageDict, this.pages.length);
      this.pages.push(newPage);
      copiedPages.push(newPage);
    }

    const srcCatalog = sourceDoc.cos.resolveDict(sourceDoc.cos.rootRef);
    const srcAcroForm = srcCatalog ? sourceDoc.cos.resolveDict(dictGet(srcCatalog, "AcroForm")) : undefined;
    const srcFieldsArr = srcAcroForm ? sourceDoc.cos.resolveArray(dictGet(srcAcroForm, "Fields")) : undefined;
    if (srcFieldsArr && srcFieldsArr.items.length > 0) {
      const dstCatalog = this.cos.resolveDict(this.cos.rootRef)!;
      let namespace: PdfCosRef | undefined;
      if (options.formState && selectedFields.size) {
        namespace = options.formState.get(0);
        if (!namespace) {
          const form = this.cos.resolveDict(dictGet(dstCatalog, "AcroForm"));
          const names = new Set<string>();
          for (const root of this.cos.resolveArray(form && dictGet(form, "Fields"))?.items ?? []) {
            const field = this.cos.resolveDict(root), name = field && this.cos.resolve(dictGet(field, "T"));
            if (name?.kind === "string") names.add(decodePdfString(name));
          }
          let collision = false;
          for (const root of srcFieldsArr.items) {
            const field = sourceDoc.cos.resolveDict(root), name = field && sourceDoc.cos.resolve(dictGet(field, "T"));
            if (name?.kind === "string") { const text = decodePdfString(name); collision ||= names.has(text); names.add(text); }
          }
          namespace = cosRef(0);
          if (collision) {
            let prefix = 1; while (names.has(String(prefix))) { if (++work % 16 === 0) yield; prefix++; }
            namespace = this.cos.allocateObject(cosDict({ T: cosString(String(prefix)), Kids: cosArray([]) }));
          }
          options.formState.set(0, namespace);
        }
        for (const { reference: original, dict: source } of selectedFields.values()) {
          const reference = yield* cloneNode(original), target = this.cos.resolveDict(reference);
          const kids = sourceDoc.cos.resolveArray(dictGet(source, "Kids"));
          if (!target || !kids) continue;
          const merged = [...(this.cos.resolveArray(dictGet(target, "Kids"))?.items ?? [])];
          for (const kid of kids.items) {
            if (kid.kind !== "ref" || !selectedFields.has(kid.objectNumber)) continue;
            const child = yield* cloneNode(kid);
            if (!merged.some(item => item.kind === "ref" && child.kind === "ref" && item.objectNumber === child.objectNumber)) merged.push(child);
          }
          dictSet(target, "Kids", cosArray(merged));
        }
      }
      const hasClonedDescendant = (node: PdfCosNode | undefined, visited = new Set<number>()): boolean => {
        if (!node) return false;
        if (node.kind === "ref") {
          if (memo.has(node.objectNumber)) return true;
          if (visited.has(node.objectNumber)) return false;
          visited.add(node.objectNumber);
        }
        const d = sourceDoc.cos.resolveDict(node);
        if (!d) return false;
        const kids = sourceDoc.cos.resolveArray(dictGet(d, "Kids"));
        if (!kids) return false;
        return kids.items.some(k => hasClonedDescendant(k, visited));
      };

      const clonedRootFieldRefs: PdfCosRef[] = [];
      for (const item of srcFieldsArr.items) {
        if (++work % 16 === 0) yield;

        if (options.formState && (item.kind !== "ref" || !selectedFields.has(item.objectNumber) || reusedFields.has(item.objectNumber))) continue;
        if (!hasClonedDescendant(item)) continue;
        const cloned = (yield* cloneNode(item));
        if (cloned.kind === "ref") {
          const clonedDict = this.cos.resolveDict(cloned);
          const kidsArr = clonedDict ? this.cos.resolveArray(dictGet(clonedDict, "Kids")) : undefined;
          if (!options.formState && clonedDict && kidsArr && item.kind === "ref") {
            const srcDict = sourceDoc.cos.resolveDict(item);
            const srcKids = srcDict ? sourceDoc.cos.resolveArray(dictGet(srcDict, "Kids")) : undefined;
            if (srcKids && srcKids.items.length === kidsArr.items.length) {
              const filteredKids = kidsArr.items.filter((_, kIdx) => hasClonedDescendant(srcKids.items[kIdx]));
              if (filteredKids.length > 0) {
                dictSet(clonedDict, "Kids", cosArray(filteredKids));
              }
            }
          }
          if (!clonedRootFieldRefs.some(root => root.objectNumber === cloned.objectNumber)) clonedRootFieldRefs.push(cloned);
        }
      }

      if (clonedRootFieldRefs.length > 0) {
        const dstCatalog = this.cos.resolveDict(this.cos.rootRef);
        if (dstCatalog) {
          let dstAcroForm = this.cos.resolveDict(dictGet(dstCatalog, "AcroForm"));
          if (!dstAcroForm) {
            dstAcroForm = cosDict({ Fields: cosArray([]) });
            dictSet(dstCatalog, "AcroForm", this.cos.allocateObject(dstAcroForm));
          }
          let dstFields = this.cos.resolveArray(dictGet(dstAcroForm, "Fields"));
          if (!dstFields) {
            dstFields = cosArray([]);
            dictSet(dstAcroForm, "Fields", dstFields);
          }
          const existingNums = new Set(
            dstFields.items.filter((x): x is PdfCosRef => x.kind === "ref").map(x => x.objectNumber)
          );
          if (!options.formState) {
            const names = new Set<string>();
            for (const root of dstFields.items) {
              if (++work % 16 === 0) yield;
              const field = this.cos.resolveDict(root), name = field && this.cos.resolve(dictGet(field, "T"));
              if (name?.kind === "string") names.add(decodePdfString(name));
            }
            // Reserve incoming names so a collision cannot steal another source field's name.
            const reserved = new Set(names);
            for (const root of clonedRootFieldRefs) {
              if (++work % 16 === 0) yield;
              const field = this.cos.resolveDict(root), name = field && this.cos.resolve(dictGet(field, "T"));
              if (name?.kind === "string") reserved.add(decodePdfString(name));
            }
            for (const root of clonedRootFieldRefs) {
              if (++work % 16 === 0) yield;
              if (existingNums.has(root.objectNumber)) continue;
              const field = this.cos.resolveDict(root), name = field && this.cos.resolve(dictGet(field, "T"));
              if (name?.kind !== "string") continue;
              const base = decodePdfString(name);
              let renamed = base;
              if (names.has(base)) {
                let suffix = 1;
                while (reserved.has(`${base}+${suffix}`)) { if (++work % 16 === 0) yield; suffix++; }
                renamed = `${base}+${suffix}`;
                dictSet(field!, "T", cosString(renamed));
              }
              names.add(renamed); reserved.add(renamed);
            }
          }
          for (const fRef of clonedRootFieldRefs) {
            if (++work % 16 === 0) yield;

            if (!existingNums.has(fRef.objectNumber)) {
              if (namespace?.objectNumber) {
                const parent = this.cos.resolveDict(namespace)!;
                this.cos.resolveArray(dictGet(parent, "Kids"))!.items.push(fRef);
                dictSet(this.cos.resolveDict(fRef)!, "Parent", namespace);
                if (!existingNums.has(namespace.objectNumber)) { dstFields.items.push(namespace); existingNums.add(namespace.objectNumber); }
              } else dstFields.items.push(fRef);
              existingNums.add(fRef.objectNumber);
            }
          }
          const needAppearances = sourceDoc.cos.resolve(dictGet(srcAcroForm!, "NeedAppearances"));
          // Any copied source requiring regeneration makes it necessary for the combined form.
          if (needAppearances?.kind === "boolean" && (needAppearances.value || !dictGet(dstAcroForm, "NeedAppearances"))) {
            dictSet(dstAcroForm, "NeedAppearances", needAppearances);
          }
          const sigFlags = sourceDoc.cos.resolve(dictGet(srcAcroForm!, "SigFlags"));
          const existingFlags = this.cos.resolve(dictGet(dstAcroForm, "SigFlags"));
          if (sigFlags?.kind === "number") {
            dictSet(dstAcroForm, "SigFlags", cosNumber(sigFlags.value | (existingFlags?.kind === "number" ? existingFlags.value : 0)));
          }
        }
      }
    }

    if (srcAcroForm && srcFieldsArr) {
      const form = this.cos.resolveDict(dictGet(this.cos.resolveDict(this.cos.rootRef)!, "AcroForm"));
      if (form && (selectedFields.size || srcFieldsArr.items.some(item => item.kind === "ref" && memo.has(item.objectNumber)))) {
        const dr = dictGet(srcAcroForm, "DR"), cloned = dr ? yield* cloneNode(dr) : undefined;
        const merge = mergeFormResourcesSteps(dictGet(form, "DR"), cloned);
        let step = merge.next();
        while (!step.done) { if (++work % 16 === 0) yield; step = merge.next(this.cos.resolve(step.value)); }
        const { resources, names } = step.value;
        if (resources.entries.length) dictSet(form, "DR", resources);
        const defaultAppearance = sourceDoc.cos.resolve(dictGet(srcAcroForm, "DA"));
        if (defaultAppearance?.kind === "string" && !dictGet(form, "DA")) dictSet(form, "DA", renameFormAppearance(defaultAppearance, names));
        const seen = new Set<number>();
        const copyDefaults = function* (this: PdfDocument, node: PdfCosNode, root: boolean, inheritedNames: typeof names): Generator<void, void, void> {
          if (++work % 16 === 0) yield;
          if (node.kind !== "ref" || seen.has(node.objectNumber) || (options.formState && !selectedFields.has(node.objectNumber))) return;
          seen.add(node.objectNumber);
          const reference = memo.get(node.objectNumber), source = sourceDoc.cos.resolveDict(node), target = reference && this.cos.resolveDict(reference);
          if (!source || !target) return;
          // Local DR dictionaries already travel with their fields and shadow AcroForm resources.
          const localNames = new Map(inheritedNames), local = sourceDoc.cos.resolveDict(dictGet(source, "DR"));
          for (const entry of local?.entries ?? []) {
            const category = sourceDoc.cos.resolveDict(entry.value), renamed = new Map(localNames.get(entry.key.decoded));
            for (const item of category?.entries ?? []) renamed.delete(item.key.decoded);
            localNames.set(entry.key.decoded, renamed);
          }
          const da = sourceDoc.cos.resolve(dictGet(source, "DA")) ?? (root ? defaultAppearance : undefined);
          if (da?.kind === "string") dictSet(target, "DA", renameFormAppearance(da, localNames));
          for (const kid of sourceDoc.cos.resolveArray(dictGet(source, "Kids"))?.items ?? []) yield* copyDefaults.call(this, kid, false, localNames);
        };
        for (const root of srcFieldsArr.items) yield* copyDefaults.call(this, root, true, names);
      }
    }

    if (options.preserveCatalog && srcAcroForm) {
      const target = this.cos.resolveDict(this.cos.rootRef)!;
      let form = this.cos.resolveDict(dictGet(target, "AcroForm"));
      if (!form) {
        form = cosDict({ Fields: cosArray([]) });
        dictSet(target, "AcroForm", this.cos.allocateObject(form));
      }
      for (const { key, value } of srcAcroForm.entries) {
        if (key.decoded !== "Fields" && !dictGet(form, key.decoded)) dictSet(form, key.decoded, yield* cloneNode(value));
      }
    }

    // Each occurrence owns its annotation dictionaries, even without optional /P.
    // Navigation keeps its first target.
    // Widgets also copy their field ancestry; /V (including signatures) stays shared.
    const copiedForm = this.cos.resolveDict(dictGet(this.cos.resolveDict(this.cos.rootRef)!, "AcroForm"));
    const copiedFields = copiedForm && this.cos.resolveArray(dictGet(copiedForm, "Fields"));
    const seenAnnotations = new Set<number>();
    const names = new Set<string>(), fieldSuffixes = new Map<number, number>();
    for (const field of copiedFields?.items ?? []) {
      const dict = this.cos.resolveDict(field), name = dict && this.cos.resolve(dictGet(dict, "T"));
      if (name?.kind === "string") names.add(decodePdfString(name));
    }
    for (const page of copiedPages) {
      const annots = this.cos.resolveArray(dictGet(page.pageDict, "Annots"));
      if (!annots) continue;
      const replacements = new Map<number, PdfCosRef>();
      const items = [...annots.items];
      const fields = new Map<number, PdfCosDict>();
      for (const [index, annot] of items.entries()) {
        if (++work % 16 === 0) yield;
        const widget = this.cos.resolveDict(annot), subtype = widget && dictGet(widget, "Subtype");
        if (widget && !(subtype?.kind === "name" && subtype.decoded === "Widget")) {
          const owned = { ...widget, entries: widget.entries.map(entry => ({ ...entry })) };
          if (dictGet(owned, "P")) dictSet(owned, "P", page.ref);
          if (annot.kind === "ref") {
            if (seenAnnotations.has(annot.objectNumber)) replacements.set(annot.objectNumber, this.cos.allocateObject(owned));
            else { seenAnnotations.add(annot.objectNumber); this.cos.setObject(annot.objectNumber, owned, 0); }
          } else items[index] = owned;
          continue;
        }
        if (!copiedFields || annot.kind !== "ref" || subtype?.kind !== "name" || subtype.decoded !== "Widget") continue;
        if (!seenAnnotations.has(annot.objectNumber)) {
          seenAnnotations.add(annot.objectNumber);
          dictSet(widget!, "P", page.ref);
          continue;
        }
        let node: PdfCosNode | undefined = annot;
        while (node?.kind === "ref" && !replacements.has(node.objectNumber)) {
          if (++work % 16 === 0) yield;
          const field = this.cos.resolveDict(node);
          if (!field) break;
          replacements.set(node.objectNumber, this.cos.allocateObject({ kind: "null" }));
          fields.set(node.objectNumber, field);
          node = dictGet(field, "Parent");
        }
      }
      for (const [number, original] of fields) {
        if (++work % 16 === 0) yield;
        const field = { ...original, entries: original.entries.map(entry => ({ ...entry })) };
        const parent = dictGet(field, "Parent"), kids = this.cos.resolveArray(dictGet(field, "Kids"));
        if (parent?.kind === "ref" && replacements.has(parent.objectNumber)) dictSet(field, "Parent", replacements.get(parent.objectNumber)!);
        else {
          const name = this.cos.resolve(dictGet(field, "T"));
          if (name?.kind === "string") {
            const base = decodePdfString(name); let suffix = (fieldSuffixes.get(number) ?? 0) + 1;
            while (names.has(`${base}+${suffix}`)) { if (++work % 16 === 0) yield; suffix++; }
            fieldSuffixes.set(number, suffix);
            const renamed = `${base}+${suffix}`; names.add(renamed); dictSet(field, "T", cosString(renamed));
          }
          copiedFields!.items.push(replacements.get(number)!);
        }
        if (kids) dictSet(field, "Kids", cosArray(kids.items.flatMap(kid => kid.kind === "ref" && replacements.has(kid.objectNumber) ? [replacements.get(kid.objectNumber)!] : [])));
        const subtype = dictGet(field, "Subtype");
        if (subtype?.kind === "name" && subtype.decoded === "Widget") dictSet(field, "P", page.ref);
        this.cos.setObject(replacements.get(number)!.objectNumber, field, 0);
      }
      // Resolve associations only after every annotation in this occurrence has an ID.
      if (replacements.size) for (const annot of items) {
        if (++work % 16 === 0) yield;
        const reference = annot.kind === "ref" ? replacements.get(annot.objectNumber) ?? annot : annot;
        const owned = this.cos.resolveDict(reference), subtype = owned && dictGet(owned, "Subtype");
        if (!owned || (subtype?.kind === "name" && subtype.decoded === "Widget")) continue;
        for (const key of subtype?.kind === "name" && subtype.decoded === "Popup" ? ["Popup", "IRT", "Parent"] : ["Popup", "IRT"]) {
          const target = dictGet(owned, key);
          if (target?.kind === "ref" && replacements.has(target.objectNumber)) dictSet(owned, key, replacements.get(target.objectNumber)!);
        }
      }
      if (replacements.size || items.some((item, index) => item !== annots.items[index])) dictSet(page.pageDict, "Annots", cosArray(items.map(annot => annot.kind === "ref" ? replacements.get(annot.objectNumber) ?? annot : annot)));
    }

    const srcOcProps = srcCatalog ? dictGet(srcCatalog, "OCProperties") : undefined;
    if (srcOcProps && !options.layerState?.has(0)) {
      const dstCatalog = this.cos.resolveDict(this.cos.rootRef);
      if (dstCatalog) {
        const incoming = yield* cloneNode(srcOcProps), previous = dictGet(dstCatalog, "OCProperties");
        if (!previous) dictSet(dstCatalog, "OCProperties", incoming);
        else {
          const merge = mergeOptionalContentSteps(previous, incoming);
          let step = merge.next();
          while (!step.done) {
            yield;
            const value = this.cos.resolve(step.value);
            this.cos.memory?.retain(256 + (value?.kind === "array" ? value.items.length * 64 : value?.kind === "dict" ? value.entries.length * 128 : 0));
            step = merge.next(value);
          }
          if (previous.kind === "ref") this.cos.setObject(previous.objectNumber, step.value, 0);
          else dictSet(dstCatalog, "OCProperties", this.cos.allocateObject(step.value));
        }
      }
    }

    if (srcOcProps) options.layerState?.set(0, this.cos.rootRef!);

    if (options.includeNames) {
      const merge = mergeNamesSteps(this.cos.resolveDict(this.cos.rootRef)!, srcCatalog && dictGet(srcCatalog, "Names"));
      let step = merge.next();
      while (!step.done) {
        yield;
        const request = step.value;
        this.cos.memory?.retain(256);
        if ("copy" in request) step = merge.next(yield* cloneNode(request.copy));
        else if ("write" in request) step = merge.next(this.cos.allocateObject(request.write));
        else {
          const value = (request.source ? sourceDoc.cos : this.cos).resolve(request.read);
          this.cos.memory?.retain(value?.kind === "array" ? value.items.length * 64 : value?.kind === "dict" ? value.entries.length * 128 : value?.kind === "string" ? value.bytes.length : 0);
          step = merge.next(value);
        }
      }
    }

    if (options.includeOutputIntents) {
      const merge = mergeOutputIntentsSteps(this.cos.resolveDict(this.cos.rootRef)!, srcCatalog && dictGet(srcCatalog, "OutputIntents"), this.outputIntentMode);
      let step = merge.next();
      while (!step.done) {
        yield;
        const request = step.value;
        this.cos.memory?.retain(256);
        if ("copy" in request) step = merge.next(yield* cloneNode(request.copy));
        else if ("read" in request) step = merge.next((request.source ? sourceDoc.cos : this.cos).resolve(request.read));
        else { options.outputIntentWarning?.(request.warning); step = merge.next(); }
      }
      this.outputIntentMode = step.value;
    }

    if (options.preserveCatalog && srcCatalog) {
      const target = this.cos.resolveDict(this.cos.rootRef)!;
      for (const { key, value } of srcCatalog.entries) {
        if (["Type", "Catalog", "Pages", "AcroForm"].includes(key.decoded) || dictGet(target, key.decoded)) continue;
        dictSet(target, key.decoded, yield* cloneNode(value));
      }
    }

    if (options.includeStructure) {
      const structure = cosDict({});
      for (const field of ["StructTreeRoot", "MarkInfo"]) {
        const value = srcCatalog && dictGet(srcCatalog, field);
        if (value) dictSet(structure, field, yield* cloneNode(value));
      }
      const pages = copiedPages[Symbol.iterator](), merge = mergeStructureSteps(this.cos.resolveDict(this.cos.rootRef)!, structure);
      let step = merge.next();
      while (!step.done) {
        yield;
        const request = step.value;
        if (request.depth > 128) throw new PdfError("E_LIMIT", "PDF structure depth limit exceeded");
        this.cos.memory?.retain(256);
        if ("page" in request) step = merge.next(pages.next().value?.ref);
        else if ("read" in request) step = merge.next(this.cos.resolve(request.read));
        else {
          const ref = request.reference ?? this.cos.allocateObject(request.value);
          if (request.reference) this.cos.setObject(ref.objectNumber, request.value, 0);
          step = merge.next(ref);
        }
      }
    }

    if (options.preserveCatalog) yield* repairStructure.call(this);
    if (options.preserveCatalog) yield* prune(this, this.cos.resolveDict(this.cos.rootRef)!);
    this.syncPageTree();
    return copiedPages;
  }

  copyPagesFrom(sourceDoc: PdfDocument, indices: readonly number[]): PdfPage[] {
    return drainWork(this.copyPagesFromSteps(sourceDoc, indices));
  }

  embedStandardFont(fontName: Standard14FontName): PdfFontHandle {
    return createStandardFontHandle(fontName);
  }

  embedFont(ttfBytes: Uint8Array): PdfFontHandle {
    return createTrueTypeFontHandle(parseTrueTypeFont(ttfBytes));
  }

  embedRgbImage(width: number, height: number, rgbBytes: Uint8Array): PdfImageHandle {
    const streamObj = cosStream(rgbBytes, {
      memory: this.cos.memory,
      dict: cosDict({
        Type: cosName("XObject"),
        Subtype: cosName("Image"),
        Width: cosNumber(width),
        Height: cosNumber(height),
        ColorSpace: cosName("DeviceRGB"),
        BitsPerComponent: cosNumber(8),
      }),
      compress: true,
    });
    const xobjectRef = this.cos.allocateObject(streamObj);
    return { xobjectRef, width, height };
  }

  embedPng(pngBytes: Uint8Array): PdfImageHandle {
    let decoded: { width: number; height: number; data: Uint8Array };
    try {
      decoded = decodePng(pngBytes);
    } catch (err) {
      throw new PdfError("E_PARSE", (err as Error).message);
    }
    const { width, height, data } = decoded;
    const rgbBytes = new Uint8Array(width * height * 3);
    const aBuf = new Uint8Array(width * height);
    let hasTransparency = false;
    for (let i = 0; i < width * height; i++) {
      rgbBytes[i * 3] = data[i * 4]!;
      rgbBytes[i * 3 + 1] = data[i * 4 + 1]!;
      rgbBytes[i * 3 + 2] = data[i * 4 + 2]!;
      const a = data[i * 4 + 3]!;
      aBuf[i] = a;
      if (a < 255) hasTransparency = true;
    }
    const alphaBytes = hasTransparency ? aBuf : undefined;
    if (alphaBytes) {
      const smaskStream = cosStream(alphaBytes, {
        memory: this.cos.memory,
        dict: cosDict({
          Type: cosName("XObject"),
          Subtype: cosName("Image"),
          Width: cosNumber(width),
          Height: cosNumber(height),
          ColorSpace: cosName("DeviceGray"),
          BitsPerComponent: cosNumber(8),
        }),
        compress: true,
      });
      const smaskRef = this.cos.allocateObject(smaskStream);
      const streamObj = cosStream(rgbBytes, {
      memory: this.cos.memory,
        dict: cosDict({
          Type: cosName("XObject"),
          Subtype: cosName("Image"),
          Width: cosNumber(width),
          Height: cosNumber(height),
          ColorSpace: cosName("DeviceRGB"),
          BitsPerComponent: cosNumber(8),
          SMask: smaskRef,
        }),
        compress: true,
      });
      const xobjectRef = this.cos.allocateObject(streamObj);
      return { xobjectRef, width, height };
    }
    return this.embedRgbImage(width, height, rgbBytes);
  }

  embedJpg(jpegBytes: Uint8Array): PdfImageHandle {
    if (jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
      throw new PdfError("E_PARSE", "Invalid JPEG signature");
    }
    let width = 1;
    let height = 1;
    let components = 3;
    let adobe = false;
    let pos = 2;
    while (pos + 1 < jpegBytes.length) {
      if (jpegBytes[pos] !== 0xff) {
        pos++;
        continue;
      }
      while (pos < jpegBytes.length && jpegBytes[pos] === 0xff) pos++;
      if (pos >= jpegBytes.length) break;
      const marker = jpegBytes[pos++]!;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
      if (pos + 1 >= jpegBytes.length) break;
      const segLen = ((jpegBytes[pos]! << 8) | jpegBytes[pos + 1]!) - 2;
      pos += 2;
      if (segLen < 0 || pos + segLen > jpegBytes.length) break;
      if (marker === 0xee && segLen >= 12 &&
          jpegBytes[pos] === 0x41 && jpegBytes[pos + 1] === 0x64 &&
          jpegBytes[pos + 2] === 0x6f && jpegBytes[pos + 3] === 0x62 && jpegBytes[pos + 4] === 0x65) {
        adobe = true;
      }
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 6) {
        height = Math.max(1, (jpegBytes[pos + 1]! << 8) | jpegBytes[pos + 2]!);
        width = Math.max(1, (jpegBytes[pos + 3]! << 8) | jpegBytes[pos + 4]!);
        components = jpegBytes[pos + 5]!;
      }
      pos += segLen;
    }
    const csName = components === 1 ? "DeviceGray" : components === 4 ? "DeviceCMYK" : "DeviceRGB";
    const streamObj = cosStream(jpegBytes, {
      memory: this.cos.memory,
      dict: cosDict({
        Type: cosName("XObject"),
        Subtype: cosName("Image"),
        Width: cosNumber(width),
        Height: cosNumber(height),
        ColorSpace: cosName(csName),
        // Adobe CMYK and YCCK use complemented samples; DCTDecode honors
        // APP14's color transform, while PDF Decode restores ink polarity.
        ...(components === 4 && adobe ? { Decode: cosArray([1, 0, 1, 0, 1, 0, 1, 0].map(value => cosNumber(value))) } : {}),
        BitsPerComponent: cosNumber(8),
        Filter: cosName("DCTDecode"),
      }),
      compress: false,
    });
    const xobjectRef = this.cos.allocateObject(streamObj);
    return { xobjectRef, width, height };
  }

  embedJpeg(jpegBytes: Uint8Array): PdfImageHandle {
    return this.embedJpg(jpegBytes);
  }

  private ensureInfoDict(): PdfCosDict {
    if (this.cos.infoRef) {
      const existing = this.cos.resolveDict(this.cos.infoRef);
      if (existing) return existing;
    }
    const infoDict = cosDict({});
    this.cos.infoRef = this.cos.allocateObject(infoDict);
    return infoDict;
  }

  getMetadata(): PdfMetadataInfo {
    return {
      title: this.cos.getInfoString("Title"),
      author: this.cos.getInfoString("Author"),
      subject: this.cos.getInfoString("Subject"),
      keywords: this.cos.getInfoString("Keywords"),
      creator: this.cos.getInfoString("Creator"),
      producer: this.cos.getInfoString("Producer"),
    };
  }

  private encodeInfoString(value: string | readonly string[]): PdfCosString {
    if (typeof value === "string") return cosString(value, undefined, this.cos.memory);
    let length = Math.max(0, value.length - 1) * 2;
    for (const keyword of value) length += keyword.length;
    // The joined UTF-16 string and join's element slots are edit-owned scratch.
    const release = this.cos.memory?.budget?.reserve(64 + length * 2 + value.length * 8);
    try { return cosString(value.join(", "), undefined, this.cos.memory); }
    finally { release?.(); }
  }

  setTitle(title: string): void {
    const value = this.encodeInfoString(title);
    dictSet(this.ensureInfoDict(), "Title", value);
  }

  setAuthor(author: string): void {
    const value = this.encodeInfoString(author);
    dictSet(this.ensureInfoDict(), "Author", value);
  }

  setSubject(subject: string): void {
    const value = this.encodeInfoString(subject);
    dictSet(this.ensureInfoDict(), "Subject", value);
  }

  setKeywords(keywords: readonly string[] | string): void {
    const value = this.encodeInfoString(keywords);
    dictSet(this.ensureInfoDict(), "Keywords", value);
  }

  setCreator(creator: string): void {
    const value = this.encodeInfoString(creator);
    dictSet(this.ensureInfoDict(), "Creator", value);
  }

  setProducer(producer: string): void {
    const value = this.encodeInfoString(producer);
    dictSet(this.ensureInfoDict(), "Producer", value);
  }

  setMetadata(info: Omit<PdfMetadataInfo, "keywords"> & { readonly keywords?: readonly string[] | string | undefined }): void {
    let entries: PdfDictEntry[] | undefined;
    // Prepare every value before changing Info so a refused batch leaves it intact.
    for (const [field, key] of metadataFields) {
      if (info[field] === undefined) continue;
      const value = this.encodeInfoString(info[field]);
      (entries ??= []).push({ key: cosName(key), value });
    }
    if (!entries) return;
    const dict = this.ensureInfoDict();
    for (const { key, value } of entries) dictSet(dict, key.decoded, value);
  }

  extractPage(index: number, modeOrOptions?: ExtractTextOptions["mode"] | ExtractTextOptions): PdfExtractedPage {
    const opts: ExtractTextOptions | undefined =
      typeof modeOrOptions === "string" ? { mode: modeOrOptions } : modeOrOptions;
    return this.getPage(index).extractPage(opts);
  }

  renderPageToPng(index: number, options?: RenderToPngOptions): Uint8Array {
    return renderDisplayListToPng(this.getPage(index).evaluateDisplayList({ maxFormDepth: options?.maxFormDepth }), options);
  }

  getFormFields(): PdfFormFieldInfo[] {
    return getDocumentFormFields(this.cos);
  }

  setFormField(fieldName: string, value: string | boolean | string[], replacementFont?: string): void {
    setDocumentFormField(this.cos, fieldName, value, replacementFont);
  }

  extractPages(options?: ExtractTextOptions): PdfExtractedPage[] {
    return this.pages.map(p => p.extractPage(options));
  }

  extractText(modeOrOptions?: ExtractTextOptions["mode"] | ExtractTextOptions): string {
    const options: ExtractTextOptions | undefined = typeof modeOrOptions === "string" ? { mode: modeOrOptions } : modeOrOptions;
    return this.pages.map(p => formatExtractedPageText(p.extractPage(options), options)).join("\n\n");
  }

  extractTables(): PdfExtractedTable[] {
    return this.pages.flatMap(p => p.extractTables());
  }

  toSemanticAst(): PdfSemanticNode[] {
    const extractedPages = this.extractPages({ mode: "logical" });
    const tablesByPage = new Map<number, readonly PdfExtractedTable[]>();
    const displayLists = this.pages.map(p => {
      const dl = p.evaluateDisplayList();
      tablesByPage.set(p.index, p.extractTables());
      return dl;
    });
    return buildSemanticAstFromPages(extractedPages, tablesByPage, displayLists);
  }

  private prepareSave(options: SavePdfOptions): boolean {
    this.syncPageTree();
    if (this.cos.requiresFullRewrite) {
      pruneUnusedResources(this.cos, this.pages);
    }
    if (this.cos.requiresFullRewrite || options.removeUnreferencedObjects) discardUnreachableObjects(this.cos);
    const incremental = !!options.incremental && !options.encrypt && !options.removeUnreferencedObjects && !options.qdf && !this.cos.requiresFullRewrite && this.cos.bytes.length > 0;
    if (incremental && this.cos.version > this.originalVersion) {
      // Incremental revisions preserve the header; the catalog carries upgrades.
      const catalog = this.cos.resolveDict(this.cos.rootRef);
      const version = catalog ? this.cos.resolve(dictGet(catalog, "Version")) : undefined;
      if (catalog && (version?.kind !== "name" || version.decoded < this.cos.version)) {
        dictSet(catalog, "Version", cosName(this.cos.version));
      }
    }
    return incremental;
  }

  /** Write owned chunks under sink backpressure without collecting the PDF output. */
  async *saveStream(options: SavePdfStreamOptions = {}, storage?: PdfOutputStorage): AsyncGenerator<Uint8Array, void, void> {
    const { signal } = options;
    signal?.throwIfAborted();
    this.cos.memory?.retain(this.cos.objects.size * 256);
    const incremental = this.prepareSave(options);
    if (options.encrypt) {
      const prepared = await drainWorkAsync(prepareEncryptedCosDocumentSteps(this.cos, options.encrypt), signal);
      yield* serializeCosDocumentChunks({ ...prepared, chunkBytes: options.chunkBytes, maxOutputBytes: options.maxOutputBytes, signal }, storage);
      return;
    }
    const objects = [...this.cos.objects.values()].sort((a, b) => a.objectNumber - b.objectNumber);
    if (incremental) {
      let turns = 0;
      for (const chunk of appendIncrementalRevisionChunks(this.cos.bytes, this.cos, objects, {
        ...(options.chunkBytes === undefined ? {} : { chunkBytes: options.chunkBytes }),
        ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
        ...(signal === undefined ? {} : { signal }),
      })) {
        signal?.throwIfAborted();
        yield chunk;
        signal?.throwIfAborted();
        if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      return;
    }
    yield* serializeCosDocumentChunks({
      memory: this.cos.memory, trailer: this.cos.trailer, objects, rootRef: this.cos.rootRef, infoRef: this.cos.infoRef, idArray: this.cos.idArray, version: this.cos.version,
      qdf: options.qdf, normalizeContent: options.normalizeContent, decodeLevel: options.decodeLevel, objectStreams: options.objectStreams, compressionLevel: options.compressionLevel, linearize: options.linearize,
      chunkBytes: options.chunkBytes, maxOutputBytes: options.maxOutputBytes, signal,
    }, storage);
  }

  async saveTo(output: { write(bytes: Uint8Array): Promise<void> }, options: SavePdfStreamOptions = {}, storage?: PdfOutputStorage): Promise<void> {
    for await (const chunk of this.saveStream(options, storage)) {
      options.signal?.throwIfAborted();
      await output.write(chunk);
      options.signal?.throwIfAborted();
    }
  }

  *saveSteps(options: SavePdfOptions = {}): Generator<void, Uint8Array, void> {
    yield;
    this.cos.memory?.retain(this.cos.objects.size * 256);
    const incremental = this.prepareSave(options);
    if (options.encrypt) {
      return (yield* encryptCosDocumentSteps(this.cos, options.encrypt));
    }
    const allObjects: PdfIndirectObject[] = [...this.cos.objects.values()].sort(
      (a, b) => a.objectNumber - b.objectNumber
    );
    if (incremental) {
      return appendIncrementalRevision(this.cos.bytes, this.cos, allObjects);
    }
    return (yield* serializeCosDocumentSteps({
      memory: this.cos.memory,
      trailer: this.cos.trailer,
      objects: allObjects,
      rootRef: this.cos.rootRef,
      infoRef: this.cos.infoRef,
      idArray: this.cos.idArray,
      version: this.cos.version,
      qdf: options.qdf, normalizeContent: options.normalizeContent, decodeLevel: options.decodeLevel,
      objectStreams: options.objectStreams, compressionLevel: options.compressionLevel,
      linearize: options.linearize,
    }));
  }

  save(options: SavePdfOptions = {}): Uint8Array {
    return drainWork(this.saveSteps(options));
  }
}

function resolveDestination(doc: PdfDocument, destOrActionNode: PdfCosNode | undefined): PdfCosNode | undefined {
  const cos = doc.cos;
  let node = cos.resolve(destOrActionNode);
  if (!node) return undefined;

  if (node.kind === "dict") {
    const actionD = dictGet(node, "D");
    const directDest = dictGet(node, "Dest");
    if (actionD) node = cos.resolve(actionD);
    else if (directDest) node = cos.resolve(directDest);
  }

  if (node?.kind === "string" || node?.kind === "name") {
    const destName = node.kind === "string" ? decodePdfString(node) : node.decoded;
    const catalog = cos.resolveDict(cos.rootRef);
    let foundTarget: PdfCosNode | undefined;
    if (catalog) {
      const catDests = cos.resolveDict(dictGet(catalog, "Dests"));
      if (catDests) {
        foundTarget = dictGet(catDests, destName);
      }
      if (!foundTarget) {
        const namesDict = cos.resolveDict(dictGet(catalog, "Names"));
        const destsTree = namesDict ? dictGet(namesDict, "Dests") : undefined;
        const lookupInNameTree = (
          treeNode: PdfCosNode | undefined,
          visited = new Set<number>()
        ): PdfCosNode | undefined => {
          if (!treeNode) return undefined;
          if (treeNode.kind === "ref") {
            if (visited.has(treeNode.objectNumber)) return undefined;
            visited.add(treeNode.objectNumber);
          }
          const d = cos.resolveDict(treeNode);
          if (!d) return undefined;
          const namesArr = cos.resolveArray(dictGet(d, "Names"));
          if (namesArr) {
            for (let i = 0; i + 1 < namesArr.items.length; i += 2) {
              const kNode = cos.resolve(namesArr.items[i]);
              const kStr =
                kNode?.kind === "string"
                  ? decodePdfString(kNode)
                  : kNode?.kind === "name"
                    ? kNode.decoded
                    : "";
              if (kStr === destName) {
                return namesArr.items[i + 1];
              }
            }
          }
          const kidsArr = cos.resolveArray(dictGet(d, "Kids"));
          if (kidsArr) {
            for (const kid of kidsArr.items) {
              const hit = lookupInNameTree(kid, visited);
              if (hit) return hit;
            }
          }
          return undefined;
        };
        foundTarget = lookupInNameTree(destsTree);
      }
    }
    node = cos.resolve(foundTarget);
    if (node?.kind === "dict") {
      const innerD = dictGet(node, "D");
      if (innerD) node = cos.resolve(innerD);
    }
  }

  return node?.kind === "array" ? node : undefined;
}

export function resolveDestinationPageIndex(doc: PdfDocument, destOrActionNode: PdfCosNode | undefined): number | undefined {
  const cos = doc.cos, node = resolveDestination(doc, destOrActionNode);
  if (node?.kind === "array" && node.items.length > 0) {
    const first = node.items[0]!;
    if (first.kind === "ref") {
      const pages = doc.getPages();
      for (let p = 0; p < pages.length; p++) {
        if (pages[p]!.ref.objectNumber === first.objectNumber) {
          return p;
        }
      }
    } else {
      const rFirst = cos.resolve(first);
      if (rFirst?.kind === "number" && rFirst.value >= 0 && rFirst.value < doc.getPageCount()) {
        return Math.round(rFirst.value);
      }
    }
  }

  return undefined;
}
