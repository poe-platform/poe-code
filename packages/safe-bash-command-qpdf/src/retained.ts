import { checkRecoveryWarning } from "./cli-control.js";
import { saveDeterministicRetainedDocumentChunks } from "./deterministic-id.js";
import { comparePdfVersions, outputPdfVersion, setRetainedPdfVersion } from "./pdf-version.js";
import { retainedSharedResources } from "./shared-resources.js";
import { optimizeRetainedImages } from "./optimize-images.js";
import { replaceWarnedInput } from "./replace-input.js";
import { coalesceRetainedContents } from "./coalesce-contents.js";
import { recompressRetainedFlate } from "./recompress-flate.js";
import { publishFileOutput as publish } from "safe-bash-contracts/filesystem-output";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { checkPageTree } from "./check-page-tree.js";
import { reachableFormFields, checkPageWidgets } from "./check-widgets.js";
import { encryptionReport } from "./encryption-report.js";
import { encryptedOutput } from "./encrypted-output.js";
import { QpdfInvalidDocument, retainedQpdfDocumentError } from "./document-validation.js";
import { applyJsonInput } from "./json-input.js";
import { createQpdfJson, type QpdfJsonOptions } from "./json.js";
import { parseQpdfPageLabels } from "./page-labels.js";
import { splitPageOutputs } from "./split.js";
import { iterateQpdfPageRange } from "./page-range.js";
import { linearizationParts } from "./linearization.js";
import { attachmentChunks, QpdfMissingAttachment } from "./attachments.js";
import { copyQpdfSelections, QpdfMissingInput, QpdfPasswordError } from "./selection.js";
import { xrefDisplayParts } from "./xref-display.js";
import { pageDisplayParts } from "./page-display.js";
import { displayNodeParts, encodeDisplayParts } from "./display.js";
import { PdfMemoryBudget, PdfMutableObjectStore, QpdfJsonDocument, copyRetainedAttachments, editRetainedDocument, PdfDuplicateAttachment, PdfMissingAttachment, PdfError, PdfPasswordError, PdfFileSource, PdfRetainedDocument, PdfStagedOutputs, saveRetainedDocumentChunks, retainedCosObjects, serializeRetainedCosDocumentChunks, cosArray, cosDict, cosName, cosNumber, cosRef, cosString, dictGet, dictSet, type PdfCosNode, type EncryptPdfOptions } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import type { QpdfLimits } from "./index.js";

export interface RetainedQpdfOptions extends QpdfJsonOptions {
  jsonInput: boolean;
  updateFromJsonFile: string | undefined;
  stampSpecs: readonly { file: string; mode: "overlay" | "underlay"; fromRange: string; toRange: string; repeatRange?: string; password?: string | Uint8Array }[];
  copyAttachmentsSpecs: readonly { file: string; prefix: string; password?: string | Uint8Array }[];
  encryptConfig: EncryptPdfOptions | undefined;
  copyEncryption: string | undefined;
  encryptionFilePassword: string | Uint8Array | undefined;
  encryptionKey: Uint8Array | undefined;
  showEncryptionKey: boolean;
  removeUnreferencedResources: "no" | "yes" | "auto";
  preserveUnreferenced: boolean;
  flattenRotation: boolean;
  generateAppearances: boolean;
  flattenAnnotations: boolean | "all" | "print" | "screen";
  externalizeInlineImages: boolean;
  iiMinBytes: number;
  removeAttachmentKeys: readonly string[];
  addAttachmentSpecs: readonly { file: string; key: string; filename: string; description?: string; replace?: boolean }[];
  inputFile: string | undefined;
  emptyInput: boolean;
  splitPagesGroup: number | undefined;
  rotateSpecs: readonly { range: string; angle: number; relative: boolean; sign: number }[];
  listAttachments: boolean;
  verbose: boolean;
  showLinearization: false | "show" | "check" | "both";
  showAttachmentKey: string | undefined;
  collateCounts: number[] | undefined;
  pageSpecs: readonly { file: string; password?: string | Uint8Array; range: string }[];
  outputFile: string | undefined;
  password: string | Uint8Array | undefined;
  replaceInput: boolean;
  decrypt: boolean;
  linearize: boolean;
  qdf: boolean;
  deterministicId: boolean;
  coalesceContents: boolean;
  recompressFlate: boolean;
  compressionLevel: number | undefined;
  optimizeImages: boolean;
  oiMinWidth: number;
  oiMinHeight: number;
  oiMinArea: number;
  normalizeContentFlag: boolean | undefined;
  streamDataMode: "compress" | "uncompress" | "preserve";
  minVersion: string | undefined;
  forceVersion: string | undefined;
  objectStreamsMode: "generate" | "disable" | "preserve";
  removeInfo: boolean;
  removeMetadata: boolean;
  removeStructure: boolean;
  removeAcroform: boolean;
  removePageLabels: boolean;
  pageLabelSpecs: readonly string[];
  warningExit0: boolean;
  noWarn: boolean;
  suppressRecovery: boolean;
  progress: boolean;
  check: boolean;
  showNpages: boolean;
  showPages: boolean;
  showXref: boolean;
  withImages: boolean;
  showEncryption: boolean;
  isEncrypted: boolean;
  requiresPassword: boolean;
  showObject: "trailer" | { objNum: number; genNum: number } | undefined;
  rawStreamData: boolean;
  filteredStreamData: boolean;
}
export async function executeRetainedQpdf(context: CommandContext, options: RetainedQpdfOptions, limits: QpdfLimits, signal: AbortSignal, inputBytes = 0, memoryBudget = limits.maxMemoryBytes !== undefined || context.memoryBudget ? new PdfMemoryBudget(limits.maxMemoryBytes, context.memoryBudget) : undefined): Promise<{ exitCode: number }> {
  const diagnostic = async (message: string) => { await writeBytes(context.stderr, new TextEncoder().encode(message), signal); return { exitCode: 2 }; };
  const inputName = options.inputFile;
  const encryptionKey = options.encryptionKey;
  const warnings = new Set<string>();
  const onWarning = (message: string, file = inputName ?? "empty") => { checkRecoveryWarning(message, options.suppressRecovery); warnings.add(`WARNING: ${file}: ${message}\n`); };
  async function success(backup?: string, written = false): Promise<{ exitCode: number }> {
    let message = warnings.size && !options.noWarn ? [...warnings].join("") : "";
    if (backup) message += `qpdf: there are warnings; original file kept in ${backup}\n`;
    if (warnings.size && !options.noWarn) message += "qpdf: operation succeeded with warnings\n";
    if (written && options.progress) message += `qpdf: ${options.outputFile ?? inputName}: write progress: 100%\n`;
    if (message) await writeBytes(context.stderr, new TextEncoder().encode(message), signal);
    return { exitCode: warnings.size && !options.warningExit0 ? 3 : 0 };
  }
  const useEmpty = options.emptyInput && !options.isEncrypted && !options.requiresPassword;
  const storage = { fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || "/tmp"), ...(memoryBudget ? { memoryBudget } : {}) };
  const inputs = new Map<string, PdfFileSource | undefined>();
  let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, output: PdfFileSource | undefined, failed = false;
  const rebuilt: PdfFileSource[] = [];
  let jsonDocument: QpdfJsonDocument | undefined;
  let splitOutputs: PdfStagedOutputs | undefined;
  let jsonOutput: Awaited<ReturnType<typeof createQpdfJson>> | undefined;
  let selectionGraph: Awaited<ReturnType<typeof copyQpdfSelections>> | undefined;
  let unrepairedDocument: PdfRetainedDocument | undefined;
  let repairedPages: PdfMutableObjectStore | undefined;
  let coalescedGraph: Awaited<ReturnType<typeof coalesceRetainedContents>> | undefined;
  let optimizedGraph: Awaited<ReturnType<typeof optimizeRetainedImages>> | undefined;
  let recompressedGraph: Awaited<ReturnType<typeof recompressRetainedFlate>> | undefined;
  let versionedGraph: Awaited<ReturnType<typeof setRetainedPdfVersion>> | undefined;
  let editedGraph: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  async function publishInspection(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, sink = context.stdout): Promise<void> {
    async function* admitted() {
      let total = 0;
      for await (const bytes of chunks) {
        if (bytes.length > limits.maxOutputBytes - total) throw new RangeError("Output byte limit exceeded");
        total += bytes.length; yield bytes;
      }
    }
    const inspection = await PdfFileSource.fromStream(context.fs, storage.directory, admitted(), { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: limits.maxOutputBytes });
    try {
      for await (const bytes of inspection.stream(0, inspection.size, signal)) await writeBytes(sink, bytes, signal);
    } finally { await inspection.close(); }
  }
  try {
    await mkdirFusePath(context.fs, storage.directory, { recursive: true, signal });
    const maximum = Math.min(limits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity);
    const acquire = async (candidate: string): Promise<PdfFileSource | undefined> => {
      if (inputs.has(candidate)) return inputs.get(candidate);
      let acquired: PdfFileSource;
      try { acquired = await PdfFileSource.open(context.fs, resolvePath(context.cwd, candidate), { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: maximum - inputBytes }); }
      catch (error) {
        signal.throwIfAborted();
        if ((error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES", "EISDIR"].includes(String(error.code))) ||
            (error instanceof PdfError && error.message === "PDF source must be a regular file")) { inputs.set(candidate, undefined); return undefined; }
        throw error;
      }
      inputs.set(candidate, acquired); inputBytes += acquired.size; context.inputBudget?.check(inputBytes);
      return acquired;
    };
    const reconstruct = async () => {
      const next = await PdfFileSource.fromStream(context.fs, storage.directory, jsonDocument!.chunks(), { ...(memoryBudget ? { memoryBudget } : {}), signal });
      rebuilt.push(next);
      await document?.close(); document = undefined;
      source = next;
      // This reconstruction is privately owned until cleanup. Keep one checked
      // snapshot for parser hits; refills retain the normal source receipt checks.
      const read = next.read, close = next.close;
      let window: { start: number; bytes: Uint8Array; release: (() => void) | undefined } | undefined;
      next.read = async (position, length, readSignal) => {
        signal.throwIfAborted(); readSignal?.throwIfAborted();
        if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(length) || length < 0 || length > next.chunkBytes || position >= next.size)
          return read.call(next, position, length, readSignal);
        length = Math.min(length, next.size - position);
        if (!window || position < window.start || position + length > window.start + window.bytes.length) {
          window?.release?.(); window = undefined;
          const count = Math.min(next.chunkBytes, next.size - position), release = next.memoryBudget?.reserve(count);
          try {
            const bytes = await read.call(next, position, count, readSignal);
            signal.throwIfAborted(); readSignal?.throwIfAborted();
            window = { start: position, bytes, release };
          } catch (error) { release?.(); throw error; }
        }
        const release = next.memoryBudget?.reserve(length);
        try { return window.bytes.slice(position - window.start, position - window.start + length); }
        finally { release?.(); }
      };
      next.close = () => {
        next.read = read; window?.release?.(); window = undefined;
        return close.call(next);
      };
      document = await PdfRetainedDocument.open(next, storage, { signal, recovery: "strict" });
      await jsonDocument!.close(); jsonDocument = undefined;
    };
    // Acquire identities and admit sizes without reading every input payload.
    for (const candidate of new Set([inputName, options.copyEncryption, options.updateFromJsonFile, ...options.pageSpecs.map(spec => spec.file), ...options.addAttachmentSpecs.map(spec => spec.file), ...options.copyAttachmentsSpecs.map(spec => spec.file), ...options.stampSpecs.map(spec => spec.file)])) {
      signal.throwIfAborted(); if (!candidate || candidate === "." || candidate === "-") continue;
      await acquire(candidate);
    }
    if (inputName === "-" || options.copyEncryption === "-" || options.updateFromJsonFile === "-" || [...options.pageSpecs, ...options.addAttachmentSpecs, ...options.copyAttachmentsSpecs, ...options.stampSpecs].some(spec => spec.file === "-")) {
      const acquired = await PdfFileSource.fromStream(context.fs, storage.directory, context.stdin, { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: maximum - inputBytes });
      inputs.set("-", acquired); inputBytes += acquired.size; context.inputBudget?.check(inputBytes);
    }
    if (useEmpty) {
      const objects = [cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }), cosDict({ Type: cosName("Pages"), Count: cosNumber(0), Kids: cosArray([]) }), cosDict({ Producer: cosString("@poe-code/pdf-ast") })];
      source = await PdfFileSource.fromStream(context.fs, storage.directory, serializeRetainedCosDocumentChunks({
        objects: objects.map((value, index) => ({ objectNumber: index + 1, generationNumber: 0, value })), rootRef: cosRef(1), infoRef: cosRef(3), signal,
      }, storage), { ...(memoryBudget ? { memoryBudget } : {}), signal });
      rebuilt.push(source);
    } else {
      if (!inputName) return await diagnostic("qpdf: an input file is required\n");
      source = inputs.get(inputName);
      if (!source) return await diagnostic(`qpdf: cannot open ${inputName}\n`);
    }
    if (options.isEncrypted || options.requiresPassword) {
      try {
        document = await PdfRetainedDocument.open(source, storage, { signal, encryptionKey, onWarning, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xref: { xrefMode: "qpdf" }, password: options.password ?? "" });
        return { exitCode: document.encryption ? (options.isEncrypted ? 0 : 3) : 2 };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PdfPasswordError) return { exitCode: 0 };
        if (error instanceof PdfError && error.code !== "E_LIMIT") return await diagnostic(`qpdf: ${inputName}: ${error.message}\n`);
        throw error;
      }
    }
    if (options.jsonInput && !useEmpty) {
      jsonDocument = new QpdfJsonDocument(storage, { signal });
      try {
        await applyJsonInput(jsonDocument, source, { dataFile: acquire }, signal);
        await reconstruct();
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof RangeError || (error instanceof PdfError && error.code === "E_LIMIT") || error instanceof FsError) throw error;
        return await diagnostic(`qpdf: ${inputName}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    try {
      document ??= await PdfRetainedDocument.open(source, storage, { signal, encryptionKey, onWarning, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xref: { xrefMode: "qpdf" }, ...(options.password === undefined ? {} : { password: options.password }) });
    } catch (error) {
      signal.throwIfAborted();
      if (options.showEncryption && !options.check && !options.showNpages && error instanceof PdfPasswordError) {
        await publishInspection(encodeDisplayParts([encryptionReport(error)], signal));
        return { exitCode: 0 };
      }
      if (!(error instanceof PdfError) || error.code === "E_LIMIT" || (error.code === "E_CAPABILITY" && error.message !== "Invalid PDF password")) throw error;
      return await diagnostic(`qpdf: ${inputName}: ${error instanceof PdfPasswordError ? "invalid password" : error.message}\n`);
    }
    const documentError = await retainedQpdfDocumentError(document);
    if (documentError) return await diagnostic(`qpdf: ${inputName ?? "empty"}: ${documentError}\n`);
    if (options.updateFromJsonFile !== undefined) {
      jsonDocument = await QpdfJsonDocument.fromDocument(document, source, storage, { signal });
      const update = inputs.get(options.updateFromJsonFile);
      if (!update) return await diagnostic(`qpdf: cannot open ${options.updateFromJsonFile}\n`);
      try { await applyJsonInput(jsonDocument, update, { dataFile: acquire }, signal); }
      catch (error) {
        signal.throwIfAborted();
        if (error instanceof RangeError || (error instanceof PdfError && error.code === "E_LIMIT") || error instanceof FsError) throw error;
        return await diagnostic(`qpdf: ${options.updateFromJsonFile}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      await reconstruct();
    }
    if (options.check || options.jsonVersion !== undefined || options.linearize || options.showPages || options.qdf || options.rotateSpecs.length || options.flattenAnnotations || options.generateAppearances || options.pageLabelSpecs.length) {
      for await (const page of document.pages()) {
        let hasMediaBox = false;
        let resources: PdfCosNode | undefined;
        let resourcesIsStream = false;
        for await (const ancestor of document.pageAncestors(page.dict, ["MediaBox", "Resources"])) {
          const box = (await document.lookup(dictGet(ancestor, "MediaBox")))?.value;
          if (box && box.kind !== "null") hasMediaBox = true;
          if (!resources || resources.kind === "null") {
            const object = await document.lookup(dictGet(ancestor, "Resources"));
            resources = object?.value;
            resourcesIsStream = Boolean(object?.stream);
          }
          // A non-null resource value overrides ancestors even when invalid.
          if (hasMediaBox && resources && resources.kind !== "null") break;
        }
        const invalidResources = resources?.kind !== "dict" || resourcesIsStream;
        if (hasMediaBox && !invalidResources) continue;
        if (!hasMediaBox) onWarning(`page ${page.index + 1}: MediaBox is undefined; setting to letter / ANSI A`);
        if (invalidResources) onWarning(`page ${page.index + 1}: Resources is missing or invalid; repairing`);
        // Checks only report the repair. Output modes retain it in a caller-backed
        // object store, leaving the input bytes and ordinary copies untouched.
        if (options.check) continue;
        if (!repairedPages) {
          repairedPages = new PdfMutableObjectStore(storage, { signal });
          for await (const object of retainedCosObjects(document, storage, { signal })) await repairedPages.set(object);
        }
        // Traversal pages carry synthetic ancestry. Repair the stored page so
        // inspection and rewriting retain its original Parent reference.
        const original = page.reference ? (await document.lookup(page.reference))?.value : page.dict;
        if (original?.kind !== "dict") continue;
        if (!hasMediaBox) dictSet(original, "MediaBox", cosArray([0, 0, 612, 792].map(value => cosNumber(value))));
        if (invalidResources) dictSet(original, "Resources", cosDict({}));
        if (page.reference) await repairedPages.set({ objectNumber: page.reference.objectNumber, generationNumber: page.reference.generationNumber, value: original });
      }
      if (repairedPages) {
        unrepairedDocument = document;
        const crossReference = document.crossReference;
        document = await PdfRetainedDocument.openStore(repairedPages, storage, {
          signal, trailer: crossReference.trailer, rootRef: crossReference.rootRef, version: crossReference.version,
          ...(crossReference.infoRef ? { infoRef: crossReference.infoRef } : {}),
          ...(crossReference.idArray ? { idArray: crossReference.idArray } : {}),
        });
      }
    }
    const inputEncryption = (unrepairedDocument ?? document).encryption;
    if (options.showLinearization || options.check || options.showNpages || options.showEncryption || options.showObject || options.showPages || options.showXref || options.listAttachments || options.showAttachmentKey !== undefined) {
      const objectNumber = options.showObject === "trailer" ? undefined : options.showObject?.objNum;
      const generationNumber = options.showObject === "trailer" ? undefined : options.showObject?.genNum;
      let count = 0, linearized = false, highest = 0, inlineCount = 0;
      let inlinePage: PdfCosNode | undefined, selectedValue: PdfCosNode | undefined = options.showObject === "trailer" ? document.crossReference.trailer : undefined, selectedLength: number | undefined;
      try {
        // Count-only requests need just the page tree. Other inspections
        // still collect the objects and validate streams they use.
        if (!options.showNpages || options.check || options.showLinearization || options.showPages || options.showObject || options.showXref) {
          for await (const object of retainedCosObjects(document, storage, { signal })) {
            highest = Math.max(highest, object.objectNumber);
            if (object.objectNumber === objectNumber && object.generationNumber === generationNumber) { selectedValue = object.value; selectedLength = object.stream?.length; }
            // Loading a buffered document authenticates every encrypted stream.
            if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
          }
        }
        // An existing stream needs neither a page count nor the inline-page fallback.
        // Combined inspections still walk the tree when they consume page information.
        if (selectedLength === undefined || !(options.rawStreamData || options.filteredStreamData) || options.check || options.showNpages || options.showPages || options.showLinearization) {
          for await (const page of document.pages()) {
            count++;
            if (!page.reference && highest + ++inlineCount === objectNumber && generationNumber === 0) inlinePage = page.dict;
          }
        }
      } catch (error) {
        signal.throwIfAborted(); if (!(error instanceof PdfError) || error.code === "E_LIMIT" || (error.code === "E_CAPABILITY" && error.message !== "Invalid PDF password")) throw error;
        return await diagnostic(`qpdf: ${inputName}: ${error.message}\n`);
      }
      const linearizationWarnings: string[] = [];
      if (options.check) {
        const parts = linearizationParts(document, source, storage, inputName, count, signal, "inspect", linearizationWarnings);
        try {
          let step = await parts.next();
          while (!step.done) { signal.throwIfAborted(); step = await parts.next(); }
          linearized = step.value;
        } finally { await parts.return(false); }
        for (const message of linearizationWarnings) onWarning(message);
      }
      let version = document.crossReference.version;
      if (options.check) {
        const tree = checkPageTree(document.crossReference.rootRef, document.depthLimit);
        let branch = tree.next(), turns = 0;
        while (!branch.done) {
          signal.throwIfAborted();
          if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          const request = branch.value;
          branch = tree.next(request?.kind === "array-item"
            ? await document.readArrayItem(request.items, request.position)
            : (await document.lookup(request))?.value);
        }
        if (branch.value) return await diagnostic(`qpdf: ${inputName ?? "empty"}: ${branch.value}\n`);
        const fields = reachableFormFields(document.crossReference.rootRef, onWarning);
        let field = fields.next();
        while (!field.done) { signal.throwIfAborted(); field = fields.next((await document.lookup(field.value))?.value); }
        for await (const page of document.pages()) {
          const contents = (await document.lookup(dictGet(page.dict, "Contents"), undefined, ["Contents"]))?.value;
          if (contents?.kind === "array") {
            const stored = contents.storedItems;
            let position = stored?.position ?? -1;
            for (let index = 0; index < (stored?.length ?? contents.items.length); index++) {
              signal.throwIfAborted();
              if (index % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
              let member = contents.items[index];
              if (stored) {
                const record = await document.readArrayItem(stored, position);
                if (record.items[0]?.kind !== "number") throw new Error("Invalid stored content-array item");
                position = record.items[0].value; member = record.items[1];
              }
              if (!(await document.lookup(member))?.stream) {
                const location = page.reference ? `page object ${page.reference.objectNumber} ${page.reference.generationNumber}: ` : "";
                return await diagnostic(`ERROR: page ${page.index + 1}: ${location}item index ${index} (from 0): ignoring non-stream in an array of streams\nqpdf: errors detected\n`);
              }
            }
          }
          const widgets = checkPageWidgets(page.dict, field.value, onWarning);
          let widget = widgets.next();
          while (!widget.done) { signal.throwIfAborted(); widget = widgets.next((await document.lookup(widget.value))?.value); }
        }
        for await (const object of retainedCosObjects(document, storage, { signal })) {
          if (!object.stream) continue;
          try {
            for await (const chunk of document.objects.decodeStream(object.objectNumber, object.generationNumber, { stopBeforeImageCodec: true, rejectInvalidDistances: true })) void chunk;
          } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
            return await diagnostic(`qpdf: ${inputName}: object ${object.objectNumber}: ${error.message}\n`);
          }
        }
        let node: PdfCosNode | undefined = document.crossReference.rootRef;
        for (const key of ["Extensions", "ADBE", "ExtensionLevel"]) {
          const resolved = await document.lookup(node);
          node = resolved?.value.kind === "dict" ? dictGet(resolved.value, key) : undefined;
        }
        const level = (await document.lookup(node))?.value;
        if (level?.kind === "number" && level.value) version += ` extension level ${level.value}`;
      }
      const chunks: (AsyncIterable<Uint8Array> | Iterable<Uint8Array>)[] = [];
      if (options.check) chunks.push(encodeDisplayParts([
        `checking ${inputName ?? "empty"}\nPDF Version: ${version}\n${encryptionReport(inputEncryption, options.showEncryptionKey)}File is ${count === 0 ? "empty" : linearized ? "linearized" : "not linearized"}\n${warnings.size ? "" : "No syntax or stream encoding errors found; the file may still contain\nerrors that qpdf cannot detect\n"}`,
      ], signal));
      if (options.showNpages) chunks.push(encodeDisplayParts([`${count}\n`], signal));
      if (options.showEncryption) chunks.push(encodeDisplayParts([encryptionReport(inputEncryption, options.showEncryptionKey)], signal));
      if (options.showLinearization) {
        const parts = linearizationParts(document, source, storage, inputName, count, signal, options.showLinearization, linearizationWarnings);
        chunks.push((async function* () {
          for await (const part of parts) yield* encodeDisplayParts([part], signal);
          for (const message of linearizationWarnings) onWarning(message);
        })());
      }
      if (options.showXref) {
        const parts = xrefDisplayParts(document, source, highest, signal);
        chunks.push((async function* () { for await (const part of parts) yield* encodeDisplayParts([part], signal); })());
      }
      if (options.showObject && !(options.check && (options.rawStreamData || options.filteredStreamData)) && objectNumber !== 0) {
        if (selectedLength !== undefined && (options.rawStreamData || options.filteredStreamData)) {
          chunks.push(document.objects.decodeStream(objectNumber!, generationNumber!, { raw: !options.filteredStreamData }));
        } else {
          function* parts() { if (selectedLength !== undefined) yield "Object is stream.  Dictionary:\n"; yield* displayNodeParts(selectedValue ?? inlinePage); yield "\n"; }
          chunks.push(encodeDisplayParts(parts(), signal));
        }
      }
      if (options.showPages) {
        const parts = pageDisplayParts(document, storage, highest, options.withImages, signal);
        chunks.push((async function* () { for await (const part of parts) yield* encodeDisplayParts([part], signal); })());
      }
      if (!chunks.length && (options.listAttachments || options.showAttachmentKey !== undefined)) {
        if (options.listAttachments && options.showAttachmentKey !== undefined) {
          await publishInspection(attachmentChunks(document, storage, undefined, signal, inputName ?? "", options.verbose, warnings), context.stderr);
        }
        chunks.push(attachmentChunks(document, storage, options.showAttachmentKey, signal, inputName ?? "", options.verbose, warnings));
      }
      await publishInspection((async function* () { for (const part of chunks) yield* part; })());
      return await success();
    }
    if (options.jsonVersion !== undefined) {
      try { editedGraph = await editRetainedDocument(document, storage, { ...(options.externalizeInlineImages ? { externalizeInlineImages: { minBytes: options.iiMinBytes, compress: options.streamDataMode !== "uncompress" } } : {}), signal }); }
      catch (error) {
        signal.throwIfAborted(); if (!(error instanceof PdfError) || error.code === "E_LIMIT" || (error.code === "E_CAPABILITY" && error.message !== "Invalid PDF password")) throw error;
        return await diagnostic(`qpdf: ${inputName}: ${error.message}\n`);
      }
      for (const key of options.jsonKeys) {
        if (options.jsonVersion === 1 && key === "qpdf") return await diagnostic("qpdf: json-key=qpdf is not valid for json=1\n");
        if (options.jsonVersion === 2 && (key === "objects" || key === "objectinfo")) return await diagnostic(`qpdf: json-key=${key} is only valid for json=1\n`);
      }
      if (options.jsonStreamDataMode === "file" && !(options.jsonStreamPrefix || (options.outputFile && options.outputFile !== "-"))) return await diagnostic("qpdf: --json-stream-data=file requires --json-stream-prefix or an output file\n");
      if (!options.jsonKeys.length || options.jsonKeys.includes("acroform")) {
        const fields = reachableFormFields(document.crossReference.rootRef, onWarning);
        let field = fields.next();
        while (!field.done) { signal.throwIfAborted(); field = fields.next((await document.lookup(field.value))?.value); }
        for await (const page of document.pages()) {
          const widgets = checkPageWidgets(page.dict, field.value, onWarning);
          let widget = widgets.next();
          while (!widget.done) { signal.throwIfAborted(); widget = widgets.next((await document.lookup(widget.value))?.value); }
        }
      }
      jsonOutput = await createQpdfJson(unrepairedDocument ?? document, editedGraph.document, source, storage, options, inputs.keys(), limits.maxOutputBytes, signal);
      const destination = options.outputFile;
      const stdout = !destination || destination === "-";
      if (stdout) for await (const bytes of jsonOutput.json.stream(0, jsonOutput.json.size, signal)) await writeBytes(context.stdout, bytes, signal);
      let wroteJson = false;
      async function writeOutput(name: string, chunks: AsyncIterable<Uint8Array>) {
        if (name === "-") { for await (const bytes of chunks) await writeBytes(context.stdout, bytes, signal); return; }
        const path = resolvePath(context.cwd, name); await mkdirFusePath(context.fs, resolvePath(path, ".."), { recursive: true, signal }); await publish(context, path, chunks, signal);
      }
      let publishing = destination;
      try {
        for await (const entry of jsonOutput.files.entries()) {
          publishing = entry.name;
          if (!stdout && entry.name === destination) { await writeOutput(entry.name, jsonOutput.json.stream(0, jsonOutput.json.size, signal)); wroteJson = true; }
          else await writeOutput(entry.name, entry.contents());
        }
        if (!stdout && !wroteJson) { publishing = destination; await writeOutput(destination!, jsonOutput.json.stream(0, jsonOutput.json.size, signal)); }
      } catch (error) {
        signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error;
        return await diagnostic(`qpdf: open ${publishing}: ${error.code === "ENOENT" ? "No such file or directory" : error.code}\n`);
      }
      return await success(undefined, true);
    }
    let outputEncryption = options.decrypt ? undefined : options.encryptConfig ?? (inputEncryption ? { encryption: inputEncryption } : undefined);
    if (options.copyEncryption !== undefined) {
      const input = inputs.get(options.copyEncryption);
      if (!input) return await diagnostic(`qpdf: cannot open ${options.copyEncryption}\n`);
      let copied: PdfRetainedDocument | undefined;
      try {
        copied = await PdfRetainedDocument.open(input, storage, { signal, password: options.encryptionFilePassword ?? "", onWarning, recovery: options.suppressRecovery ? "strict" : "repair", xref: { xrefMode: "qpdf" } });
        outputEncryption = copied.encryption ? { encryption: copied.encryption } : undefined;
      } catch (error) {
        if (!(error instanceof PdfPasswordError)) throw error;
        return await diagnostic(`qpdf: ${options.copyEncryption}: invalid password\n`);
      } finally { await copied?.close(); }
    }
    const encryption = outputEncryption?.encryption;
    if (options.forceVersion && encryption && comparePdfVersions(options.forceVersion, encryption.revision >= 6 ? "1.7.8" : encryption.revision === 5 ? "1.7.3" : encryption.version === 4 ? "1.6" : encryption.revision >= 3 ? "1.4" : "1.3") < 0) outputEncryption = undefined;
    if (options.pageSpecs.length) {
      selectionGraph = await copyQpdfSelections(document, source, inputs, storage, options, signal, onWarning);
      document = await selectionGraph.openDocument();
    }
    let pageCount = 0;
    if (options.pageLabelSpecs.length) for await (const page of document.pages()) { void page; pageCount++; }
    let pageLabels;
    try {
      pageLabels = parseQpdfPageLabels(options.pageLabelSpecs, pageCount);
    } catch (error) { return await diagnostic(`qpdf: ${(error as Error).message}\n`); }
    const destination = options.replaceInput ? inputName : options.outputFile;
    const { removeInfo, removeMetadata, removeStructure, removeAcroform, removePageLabels } = options;
    async function* rotations() {
      if (!options.rotateSpecs.length) return;
      let count = 0; for await (const ignored of document!.pages()) { void ignored; count++; }
      for (const edit of options.rotateSpecs) for (const number of iterateQpdfPageRange(edit.range, count)) {
        yield { pageIndex: number - 1, degrees: edit.angle * (edit.relative ? edit.sign : 1), relative: edit.relative };
      }
    }
    async function* attachmentCopies() {
      for (const spec of options.copyAttachmentsSpecs) {
        const input = inputs.get(spec.file); if (!input) throw new QpdfMissingInput(spec.file);
        let copied: PdfRetainedDocument;
        try { copied = await PdfRetainedDocument.open(input, storage, { ...(spec.password ? { password: spec.password } : {}), signal, onWarning: message => onWarning(message, spec.file), recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf" }); }
        catch (error) {
          if (error instanceof PdfPasswordError) throw new QpdfPasswordError(spec.file);
          throw error;
        }
        let failed = false;
        try { yield* copyRetainedAttachments(copied, storage, { prefix: spec.prefix, signal }); }
        catch (error) {
          failed = true;
          if (error instanceof PdfError && error.message.startsWith("Unsupported streaming PDF filter: ")) {
            throw new PdfError(error.code, `Unsupported PDF filter: ${error.message.slice("Unsupported streaming PDF filter: ".length)}`);
          }
          throw error;
        }
        finally { await copied.close().catch(error => { if (!failed) throw error; }); }
      }
    }
    async function* stamps() {
      let targetCount = 0; for await (const ignored of document!.pages()) { void ignored; targetCount++; }
      for (const spec of options.stampSpecs) {
        const input = inputs.get(spec.file); if (!input) throw new QpdfMissingInput(spec.file);
        const password = spec.password ?? options.password;
        let source: PdfRetainedDocument;
        try { source = await PdfRetainedDocument.open(input, storage, { signal, onWarning, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", ...(password === undefined ? {} : { password }) }); }
        catch (error) {
          if (error instanceof PdfPasswordError) throw new QpdfPasswordError(spec.file);
          throw error;
        }
        let failed = false;
        try {
          let sourceCount = 0; for await (const ignored of source.pages()) { void ignored; sourceCount++; }
          // The buffered command validates every range before applying stamps,
          // including unused repeat ranges and empty source selections.
          const sourceLabel = `${spec.mode} file ${spec.file}`;
          for (const [range, count, label] of [[spec.fromRange, sourceCount, sourceLabel], [spec.toRange, targetCount, `${spec.mode} "to" pages`], [spec.repeatRange || spec.fromRange, sourceCount, sourceLabel]] as const) {
            const validation = iterateQpdfPageRange(range, count, label); try { validation.next(); } finally { validation.return(); }
          }
          function* pages() {
            const from = iterateQpdfPageRange(spec.fromRange, sourceCount);
            let next = from.next();
            let repeat: Generator<number, void, void> | undefined;
            try {
              for (const target of iterateQpdfPageRange(spec.toRange, targetCount)) {
                if (next.done) {
                  if (!spec.repeatRange) break;
                  repeat ??= iterateQpdfPageRange(spec.repeatRange, sourceCount);
                  next = repeat.next();
                  if (next.done) { repeat = iterateQpdfPageRange(spec.repeatRange, sourceCount); next = repeat.next(); }
                  if (next.done) break;
                }
                yield { targetIndex: target - 1, sourceIndex: next.value - 1 };
                next = repeat ? repeat.next() : from.next();
              }
            } finally { from.return(); repeat?.return(); }
          }
          yield { source, mode: spec.mode, pages: pages() };
        } catch (error) { failed = true; throw error; }
        finally {
          const closed = await Promise.allSettled([source.close()]);
          const cleared = await Promise.allSettled([input.releaseCache()]);
          if (!failed) for (const result of [...closed, ...cleared]) if (result.status === "rejected") await Promise.reject(result.reason);
        }
      }
    }
    async function* attachments() {
      for (const spec of options.addAttachmentSpecs) {
        const input = inputs.get(spec.file); if (!input) throw new QpdfMissingInput(`attachment ${spec.file}`);
        yield { ...spec, length: input.size, chunks: input.stream(0, input.size, signal) };
      }
    }
    const pruneResources = options.removeUnreferencedResources === "yes" || (options.removeUnreferencedResources === "auto" && options.splitPagesGroup !== undefined && await retainedSharedResources(document, storage, signal));
    if ((options.deterministicId && options.rotateSpecs.length > 0) || options.generateAppearances || options.flattenAnnotations || options.stampSpecs.length || options.externalizeInlineImages || pruneResources || options.flattenRotation || options.copyAttachmentsSpecs.length || options.addAttachmentSpecs.length || options.removeAttachmentKeys.length || options.linearize || pageLabels.length > 0 || (options.splitPagesGroup !== undefined && (removeInfo || removeMetadata || removeStructure || removeAcroform || removePageLabels))) {
      try {
        editedGraph = await editRetainedDocument(document, storage, { onWarning, generateAppearances: options.generateAppearances, ...(options.flattenAnnotations ? { flattenAnnotations: options.flattenAnnotations === true ? "all" as const : options.flattenAnnotations } : {}), ...(options.stampSpecs.length ? { stamps: stamps() } : {}), ...(options.externalizeInlineImages ? { externalizeInlineImages: { minBytes: options.iiMinBytes, compress: options.streamDataMode !== "uncompress" } } : {}), removeUnreferencedResources: pruneResources, flattenRotation: options.flattenRotation, ...(options.copyAttachmentsSpecs.length ? { attachmentCopies: attachmentCopies() } : {}), ...(options.removeAttachmentKeys.length ? { removeAttachments: options.removeAttachmentKeys } : {}), ...(options.addAttachmentSpecs.length ? { attachments: attachments() } : {}), ...(pageLabels.length ? { pageLabels } : {}), linearize: options.linearize, removeInfo, removeMetadata, removeStructure, removeAcroform, removePageLabels, rotations: rotations(), signal });
      } catch (error) {
        signal.throwIfAborted();
        if (!options.generateAppearances || !(error instanceof PdfError) || error.code !== "E_CAPABILITY") throw error;
        return await diagnostic(`qpdf: ${inputName}: ${error.message}\n`);
      }
    }
    if (options.coalesceContents) coalescedGraph = await coalesceRetainedContents(editedGraph?.document ?? document, storage, signal);
    const normalizeContent = options.normalizeContentFlag ?? options.qdf;
    let outputDocument = coalescedGraph?.document ?? editedGraph?.document ?? document;
    if (options.optimizeImages) {
      optimizedGraph = await optimizeRetainedImages(outputDocument, storage, options, signal);
      outputDocument = optimizedGraph.document;
    }
    if (options.recompressFlate && options.streamDataMode === "compress" && options.decodeLevel !== "none" && !normalizeContent) {
      recompressedGraph = await recompressRetainedFlate(outputDocument, storage, options.decodeLevel, signal);
      outputDocument = recompressedGraph.document;
    }
    if (!destination) return await diagnostic("qpdf: an output file is required\n");
    if (!options.replaceInput && inputName !== "-" && destination === inputName) return await diagnostic("qpdf: output file may not be the same as the input file (use --replace-input)\n");
    const root = await document.lookup(document.crossReference.rootRef);
    const override = root?.value.kind === "dict" ? dictGet(root.value, "Version") : undefined;
    const inputVersion = override?.kind === "name" && Number(override.decoded) > Number(document.crossReference.version) ? override.decoded : document.crossReference.version;
    const extensions = (await document.lookup(root?.value.kind === "dict" ? dictGet(root.value, "Extensions") : undefined))?.value;
    const adobe = (await document.lookup(extensions?.kind === "dict" ? dictGet(extensions, "ADBE") : undefined))?.value;
    const version = outputPdfVersion(inputVersion, adobe?.kind === "dict" ? adobe : undefined, options.minVersion, options.forceVersion);
    const outputVersion = version.slice(0, 3);
    const extensionLevel = Number(version.split(".")[2] ?? 0);
    if (extensionLevel && version !== outputPdfVersion(inputVersion, adobe?.kind === "dict" ? adobe : undefined, undefined, undefined) && options.splitPagesGroup === undefined) {
      versionedGraph = await setRetainedPdfVersion(outputDocument, storage, version, signal);
      outputDocument = versionedGraph.document;
    }
    for await (const object of retainedCosObjects(outputDocument, storage, { signal })) {
      if (!object.stream) continue;
      try {
        for await (const chunk of outputDocument.objects.decodeStream(object.objectNumber, object.generationNumber, { stopBeforeImageCodec: true, rejectInvalidDistances: normalizeContent || options.streamDataMode === "uncompress" })) void chunk;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
        if (normalizeContent || options.streamDataMode === "uncompress") return await diagnostic(`qpdf: ${inputName}: object ${object.objectNumber}: ${error.message}\n`);
        onWarning(`object ${object.objectNumber}: ${error.message}; preserving encoded stream; resulting file may have problems`);
      }
    }
    if (options.splitPagesGroup !== undefined) {
      if (!editedGraph) for await (const object of retainedCosObjects(document, storage, { signal })) {
        if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
      }
      const parts = splitPageOutputs(outputDocument, storage, destination, options.splitPagesGroup, editedGraph ? [] : options.rotateSpecs, signal, options.decodeLevel, normalizeContent, options.linearize, options.objectStreamsMode, options.qdf, options.streamDataMode, version, options.compressionLevel, options.deterministicId);
      async function* entries() {
        // Preserve original Map insertion order when a split filename replaces
        // an input. Empty seed entries are discarded after staging.
        for (const [name, input] of inputs) if (input) yield { name, chunks: [] };
        let total = 0;
        for await (const part of parts) {
          async function* admitted() {
            const chunks = outputEncryption
              ? encryptedOutput(part.chunks, storage, { ...outputEncryption, signal, maxOutputBytes: limits.maxOutputBytes - total })
              : part.chunks;
            for await (const bytes of chunks) {
              if (bytes.length > limits.maxOutputBytes - total) throw new RangeError("Output byte limit exceeded");
              total += bytes.length; yield bytes;
            }
          }
          yield { name: part.name, chunks: admitted() };
        }
      }
      splitOutputs = await PdfStagedOutputs.create(storage, entries(), { signal, maxNameChars: Infinity });
      for await (const entry of splitOutputs.entries()) {
        if (!entry.size) continue;
        try { const path = resolvePath(context.cwd, entry.name); await mkdirFusePath(context.fs, resolvePath(path, ".."), { recursive: true, signal }); await publish(context, path, entry.contents(), signal); }
        catch (error) {
          signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error;
          return await diagnostic(`qpdf: open ${entry.name}: ${error.code === "ENOENT" ? "No such file or directory" : error.code}\n`);
        }
      }
      return await success(undefined, true);
    }
    const producer = (options.deterministicId ? saveDeterministicRetainedDocumentChunks : saveRetainedDocumentChunks)(outputDocument, storage, { removeUnreferencedObjects: !options.preserveUnreferenced || options.linearize, ...(editedGraph ? {} : { removeInfo, removeMetadata, removeStructure, removeAcroform, removePageLabels, rotations: rotations() }), signal, normalizeContent, decodeLevel: options.decodeLevel, ...(options.streamDataMode === "uncompress" ? { streamMode: "uncompress" } : {}), compressStreams: options.streamDataMode === "compress", compressionLevel: options.compressionLevel, qdf: options.qdf && !options.linearize, objectStreams: options.decrypt && inputEncryption ? "preserve" : options.objectStreamsMode, maxOutputBytes: limits.maxOutputBytes, ...(options.decrypt && inputEncryption && !selectionGraph ? { omitId: true } : {}), version: outputVersion, removeAdobeExtension: !extensionLevel && (Boolean(options.forceVersion) || Number(outputVersion) >= 2 || Number(outputVersion) > Number(inputVersion)) });
    try {
      const chunks = outputEncryption ? encryptedOutput(producer, storage, { ...outputEncryption, signal, maxOutputBytes: limits.maxOutputBytes }) : producer;
      output = await PdfFileSource.fromStream(context.fs, storage.directory, chunks, { ...(memoryBudget ? { memoryBudget } : {}), signal, maxInputBytes: limits.maxOutputBytes });
    } finally { await producer.return(undefined); }
    const backup = options.replaceInput && warnings.size && destination !== "-" ? destination + ".~qpdf-orig" : undefined;
    if (destination === "-") { for await (const bytes of output.stream(0, output.size, signal)) await writeBytes(context.stdout, bytes, signal); }
    else {
      try {
        const path = resolvePath(context.cwd, destination);
        await mkdirFusePath(context.fs, resolvePath(path, ".."), { recursive: true, signal });
        if (backup) await replaceWarnedInput(context, path, output.stream(0, output.size, signal), signal);
        else await publish(context, path, output.stream(0, output.size, signal), signal);
      }
      catch (error) {
        signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error;
        return await diagnostic(`qpdf: open ${destination}: ${error.code === "ENOENT" ? "No such file or directory" : error.code}\n`);
      }
    }
    return await success(backup, true);
  } catch (error) {
    failed = true;
    if (error instanceof PdfError && error.message.startsWith("Unsupported streaming PDF filter: ")) {
      throw new PdfError(error.code, `Unsupported PDF filter: ${error.message.slice("Unsupported streaming PDF filter: ".length)}`);
    }
    if (error instanceof PdfError && error.code === "E_PARSE") return await diagnostic(`qpdf: ${error.message}\n`);
    if (error instanceof PdfMissingAttachment) return await diagnostic(`qpdf: attachment ${error.key} not found\n`);
    if (error instanceof PdfDuplicateAttachment) return await diagnostic(`qpdf: duplicate attachment key ${error.key}\n`); if (error instanceof QpdfMissingInput || error instanceof QpdfMissingAttachment || error instanceof QpdfPasswordError || error instanceof QpdfInvalidDocument) return await diagnostic(error.message); throw error; }
  finally {
    const results = await Promise.allSettled([versionedGraph?.close(), jsonDocument?.close(), jsonOutput?.close(), splitOutputs?.close(), recompressedGraph?.close(), optimizedGraph?.close(), coalescedGraph?.close(), editedGraph?.close(), document?.close(), unrepairedDocument?.close(), repairedPages?.close(), selectionGraph?.close(), ...[...new Set([...inputs.values(), ...rebuilt, source, output])].map(input => input?.close())]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}

