import { reachableFormFields, checkPageWidgets } from "./check-widgets.js";
import { encryptionReport } from "./encryption-report.js";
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
import { PdfMutableObjectStore, QpdfJsonDocument, encryptRetainedPdfChunks, copyRetainedAttachments, editRetainedDocument, PdfDuplicateAttachment, PdfMissingAttachment, PdfError, PdfPasswordError, PdfFileSource, PdfRetainedDocument, PdfStagedOutputs, saveRetainedDocumentChunks, retainedCosObjects, serializeRetainedCosDocumentChunks, cosArray, cosDict, cosName, cosNumber, cosRef, cosString, dictGet, dictSet, type PdfCosNode, type EncryptPdfOptions } from "@poe-code/pdf-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import type { QpdfLimits } from "./index.js";

export interface RetainedQpdfOptions extends QpdfJsonOptions {
  jsonInput: boolean;
  updateFromJsonFiles: readonly string[];
  stampSpecs: readonly { file: string; mode: "overlay" | "underlay"; fromRange: string; toRange: string; repeatRange?: string; password?: string }[];
  copyAttachmentsSpecs: readonly { file: string; prefix: string; password?: string }[];
  encryptConfig: EncryptPdfOptions | undefined;
  removeUnreferencedResources: "no" | "yes" | "auto";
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
  pageSpecs: readonly { file: string; password?: string; range: string }[];
  outputFile: string | undefined;
  password: string | undefined;
  replaceInput: boolean;
  decrypt: boolean;
  linearize: boolean;
  qdf: boolean;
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
export async function executeRetainedQpdf(context: CommandContext, options: RetainedQpdfOptions, limits: QpdfLimits, signal: AbortSignal, inputBytes = 0): Promise<{ exitCode: number }> {
  const diagnostic = async (message: string) => { await writeBytes(context.stderr, new TextEncoder().encode(message), signal); return { exitCode: 2 }; };
  const inputName = options.inputFile;
  const warnings = new Set<string>();
  const onWarning = (message: string) => { warnings.add(message); };
  async function success(): Promise<{ exitCode: number }> {
    if (warnings.size && !options.noWarn) await writeBytes(context.stderr, new TextEncoder().encode([...warnings].map(message => `WARNING: ${inputName ?? "empty"}: ${message}\n`).join("") + "qpdf: operation succeeded with warnings\n"), signal);
    return { exitCode: warnings.size && !options.warningExit0 ? 3 : 0 };
  }
  const useEmpty = options.emptyInput && !options.isEncrypted && !options.requiresPassword;
  const storage = { fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || "/tmp") };
  const inputs = new Map<string, PdfFileSource | undefined>();
  let source: PdfFileSource | undefined, document: PdfRetainedDocument | undefined, output: PdfFileSource | undefined, failed = false;
  const rebuilt: PdfFileSource[] = [];
  let jsonDocument: QpdfJsonDocument | undefined;
  let splitOutputs: PdfStagedOutputs | undefined;
  let jsonOutput: Awaited<ReturnType<typeof createQpdfJson>> | undefined;
  let selectionGraph: Awaited<ReturnType<typeof copyQpdfSelections>> | undefined;
  let unrepairedDocument: PdfRetainedDocument | undefined;
  let repairedPages: PdfMutableObjectStore | undefined;
  let editedGraph: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  async function publishInspection(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, sink = context.stdout): Promise<void> {
    async function* admitted() {
      let total = 0;
      for await (const bytes of chunks) {
        if (bytes.length > limits.maxOutputBytes - total) throw new RangeError("Output byte limit exceeded");
        total += bytes.length; yield bytes;
      }
    }
    const inspection = await PdfFileSource.fromStream(context.fs, storage.directory, admitted(), { signal, maxInputBytes: limits.maxOutputBytes });
    try {
      for await (const bytes of inspection.stream(0, inspection.size, signal)) await writeBytes(sink, bytes, signal);
    } finally { await inspection.close(); }
  }
  try {
    await context.fs.mkdir(storage.directory, { recursive: true, signal });
    const maximum = Math.min(limits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity);
    const acquire = async (candidate: string): Promise<PdfFileSource | undefined> => {
      if (inputs.has(candidate)) return inputs.get(candidate);
      let acquired: PdfFileSource;
      try { acquired = await PdfFileSource.open(context.fs, resolvePath(context.cwd, candidate), { signal, maxInputBytes: maximum - inputBytes }); }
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
      const next = await PdfFileSource.fromStream(context.fs, storage.directory, jsonDocument!.chunks(), { signal });
      rebuilt.push(next);
      await document?.close(); document = undefined;
      source = next;
      document = await PdfRetainedDocument.open(next, storage, { signal, recovery: "strict" });
      await jsonDocument!.close(); jsonDocument = undefined;
    };
    // Acquire identities and admit sizes without reading every input payload.
    for (const candidate of new Set([inputName, ...options.updateFromJsonFiles, ...options.pageSpecs.map(spec => spec.file), ...options.addAttachmentSpecs.map(spec => spec.file), ...options.copyAttachmentsSpecs.map(spec => spec.file), ...options.stampSpecs.map(spec => spec.file)])) {
      signal.throwIfAborted(); if (!candidate || candidate === "." || candidate === "-") continue;
      await acquire(candidate);
    }
    if (inputName === "-" || options.updateFromJsonFiles.includes("-") || [...options.pageSpecs, ...options.addAttachmentSpecs, ...options.copyAttachmentsSpecs, ...options.stampSpecs].some(spec => spec.file === "-")) {
      const acquired = await PdfFileSource.fromStream(context.fs, storage.directory, context.stdin, { signal, maxInputBytes: maximum - inputBytes });
      inputs.set("-", acquired); inputBytes += acquired.size; context.inputBudget?.check(inputBytes);
    }
    if (useEmpty) {
      const objects = [cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }), cosDict({ Type: cosName("Pages"), Count: cosNumber(0), Kids: cosArray([]) }), cosDict({ Producer: cosString("@poe-code/pdf-ast") })];
      source = await PdfFileSource.fromStream(context.fs, storage.directory, serializeRetainedCosDocumentChunks({
        objects: objects.map((value, index) => ({ objectNumber: index + 1, generationNumber: 0, value })), rootRef: cosRef(1), infoRef: cosRef(3), signal,
      }, storage), { signal });
      rebuilt.push(source);
    } else {
      if (!inputName) return await diagnostic("qpdf: an input file is required\n");
      source = inputs.get(inputName);
      if (!source) return await diagnostic(`qpdf: cannot open ${inputName}\n`);
    }
    if (options.isEncrypted || options.requiresPassword) {
      try {
        document = await PdfRetainedDocument.open(source, storage, { signal, recovery: "repair", xref: { xrefMode: "qpdf" }, password: options.password ?? "" });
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
      document ??= await PdfRetainedDocument.open(source, storage, { signal, recovery: "repair", xref: { xrefMode: "qpdf" }, onWarning, ...(options.password === undefined ? {} : { password: options.password }) });
    } catch (error) {
      signal.throwIfAborted();
      if (options.showEncryption && !options.check && !options.showNpages && error instanceof PdfPasswordError) {
        await publishInspection(encodeDisplayParts([encryptionReport(error)], signal));
        return { exitCode: 0 };
      }
      if (!(error instanceof PdfError) || error.code === "E_LIMIT" || (error.code === "E_CAPABILITY" && error.message !== "Invalid PDF password")) throw error;
      return await diagnostic(`qpdf: ${inputName}: ${error instanceof PdfPasswordError ? "invalid password" : error.message}\n`);
    }
    const root = await document.lookup(document.crossReference.rootRef);
    if (root?.value.kind !== "dict") return await diagnostic(`qpdf: ${inputName}: unable to find /Root dictionary\n`);
    const pages = await document.lookup(dictGet(root.value, "Pages"));
    if (pages?.value.kind !== "dict" || pages.stream) return await diagnostic(`qpdf: ${inputName ?? "empty"}: unable to find page tree\n`);
    if (options.updateFromJsonFiles.length) {
      jsonDocument = await QpdfJsonDocument.fromDocument(document, source, storage, { signal });
      for (const path of options.updateFromJsonFiles) {
        const update = inputs.get(path);
        if (!update) return await diagnostic(`qpdf: cannot open ${path}\n`);
        try { await applyJsonInput(jsonDocument, update, { dataFile: acquire }, signal); }
        catch (error) {
          signal.throwIfAborted();
          if (error instanceof RangeError || (error instanceof PdfError && error.code === "E_LIMIT") || error instanceof FsError) throw error;
          return await diagnostic(`qpdf: ${path}: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      }
      await reconstruct();
    }
    if (options.check || options.jsonVersion !== undefined || options.linearize || options.showPages || options.qdf || options.rotateSpecs.length || options.flattenAnnotations || options.generateAppearances) {
      for await (const page of document.pages()) {
        let hasMediaBox = false;
        let resources: PdfCosNode | undefined;
        let resourcesIsStream = false;
        for await (const ancestor of document.pageAncestors(page.dict)) {
          const box = (await document.lookup(dictGet(ancestor, "MediaBox")))?.value;
          if (box && box.kind !== "null") hasMediaBox = true;
          if (!resources || resources.kind === "null") {
            const object = await document.lookup(dictGet(ancestor, "Resources"));
            resources = object?.value;
            resourcesIsStream = Boolean(object?.stream);
          }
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
        if (!hasMediaBox) dictSet(page.dict, "MediaBox", cosArray([0, 0, 612, 792].map(value => cosNumber(value))));
        if (invalidResources) dictSet(page.dict, "Resources", cosDict({}));
        if (page.reference) await repairedPages.set({ objectNumber: page.reference.objectNumber, generationNumber: page.reference.generationNumber, value: page.dict });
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
        for await (const page of document.pages()) {
          count++;
          if (!page.reference && highest + ++inlineCount === objectNumber && generationNumber === 0) inlinePage = page.dict;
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
        for (const message of linearizationWarnings) warnings.add(message);
      }
      let version = document.crossReference.version;
      if (options.check) {
        const fields = reachableFormFields(document.crossReference.rootRef, onWarning);
        let field = fields.next();
        while (!field.done) { signal.throwIfAborted(); field = fields.next((await document.lookup(field.value))?.value); }
        for await (const page of document.pages()) {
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
        `checking ${inputName ?? "empty"}\nPDF Version: ${version}\n${encryptionReport(inputEncryption)}File is ${count === 0 ? "empty" : linearized ? "linearized" : "not linearized"}\n${warnings.size ? "" : "No syntax or stream encoding errors found; the file may still contain\nerrors that qpdf cannot detect\n"}`,
      ], signal));
      if (options.showNpages) chunks.push(encodeDisplayParts([`${count}\n`], signal));
      if (options.showEncryption) chunks.push(encodeDisplayParts([encryptionReport(inputEncryption)], signal));
      if (options.showLinearization) {
        const parts = linearizationParts(document, source, storage, inputName, count, signal, options.showLinearization, linearizationWarnings);
        chunks.push((async function* () {
          for await (const part of parts) yield* encodeDisplayParts([part], signal);
          for (const message of linearizationWarnings) warnings.add(message);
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
          await publishInspection(attachmentChunks(document, storage, undefined, signal, inputName ?? "", options.verbose), context.stderr);
        }
        chunks.push(attachmentChunks(document, storage, options.showAttachmentKey, signal, inputName ?? "", options.verbose));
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
      if (options.jsonStreamDataMode === "file" && !(options.jsonStreamPrefix ?? (options.outputFile && options.outputFile !== "-" ? `${options.outputFile}-` : undefined))) return await diagnostic("qpdf: --json-stream-data=file requires --json-stream-prefix or an output file\n");
      jsonOutput = await createQpdfJson(unrepairedDocument ?? document, editedGraph.document, source, storage, options, inputs.keys(), limits.maxOutputBytes, signal);
      const destination = options.outputFile;
      const stdout = !destination || destination === "-";
      if (stdout) for await (const bytes of jsonOutput.json.stream(0, jsonOutput.json.size, signal)) await writeBytes(context.stdout, bytes, signal);
      let wroteJson = false;
      async function writeOutput(name: string, chunks: AsyncIterable<Uint8Array>) {
        if (name === "-") { for await (const bytes of chunks) await writeBytes(context.stdout, bytes, signal); return; }
        const path = resolvePath(context.cwd, name); await context.fs.mkdir(resolvePath(path, ".."), { recursive: true, signal }); await publish(context, path, chunks, signal);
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
      return await success();
    }
    let outputEncryption = options.decrypt ? undefined : options.encryptConfig ?? (inputEncryption ? { encryption: inputEncryption } : undefined);
    const encryption = outputEncryption?.encryption;
    if (options.forceVersion && encryption && Number(options.forceVersion) < (encryption.revision >= 5 ? 2 : encryption.version === 4 ? 1.6 : encryption.revision >= 3 ? 1.4 : 1.3)) outputEncryption = undefined;
    if (options.pageSpecs.length) {
      selectionGraph = await copyQpdfSelections(document, source, inputs, storage, options, signal);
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
        try { copied = await PdfRetainedDocument.open(input, storage, { ...(spec.password ? { password: spec.password } : {}), signal }); }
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
        try { source = await PdfRetainedDocument.open(input, storage, { signal, recovery: "repair", ...(password === undefined ? {} : { password }) }); }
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
            let next = from.next(); if (next.done) return;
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
    if (options.generateAppearances || options.flattenAnnotations || options.stampSpecs.length || options.externalizeInlineImages || options.removeUnreferencedResources !== "no" || options.flattenRotation || options.copyAttachmentsSpecs.length || options.addAttachmentSpecs.length || options.removeAttachmentKeys.length || options.linearize || pageLabels.length > 0 || (options.splitPagesGroup !== undefined && (removeInfo || removeMetadata || removeStructure || removeAcroform || removePageLabels))) {
      try {
        editedGraph = await editRetainedDocument(document, storage, { onWarning, generateAppearances: options.generateAppearances, ...(options.flattenAnnotations ? { flattenAnnotations: options.flattenAnnotations === true ? "all" as const : options.flattenAnnotations } : {}), ...(options.stampSpecs.length ? { stamps: stamps() } : {}), ...(options.externalizeInlineImages ? { externalizeInlineImages: { minBytes: options.iiMinBytes, compress: options.streamDataMode !== "uncompress" } } : {}), removeUnreferencedResources: options.removeUnreferencedResources !== "no", flattenRotation: options.flattenRotation, ...(options.copyAttachmentsSpecs.length ? { attachmentCopies: attachmentCopies() } : {}), ...(options.removeAttachmentKeys.length ? { removeAttachments: options.removeAttachmentKeys } : {}), ...(options.addAttachmentSpecs.length ? { attachments: attachments() } : {}), ...(pageLabels.length ? { pageLabels } : {}), linearize: options.linearize, removeInfo, removeMetadata, removeStructure, removeAcroform, removePageLabels, rotations: rotations(), signal });
      } catch (error) {
        signal.throwIfAborted();
        if (!options.generateAppearances || !(error instanceof PdfError) || error.code !== "E_CAPABILITY") throw error;
        return await diagnostic(`qpdf: ${inputName}: ${error.message}\n`);
      }
    }
    if (!destination) return await diagnostic("qpdf: an output file is required\n");
    if (!options.replaceInput && inputName !== "-" && destination === inputName) return await diagnostic("qpdf: output file may not be the same as the input file (use --replace-input)\n");
    const normalizeContent = options.normalizeContentFlag ?? (options.qdf || options.streamDataMode === "uncompress");
    const inputVersion = document.crossReference.version;
    const outputVersion = options.forceVersion ?? (options.minVersion && Number(options.minVersion) > Number(inputVersion) ? options.minVersion : inputVersion);
    for await (const object of retainedCosObjects(editedGraph?.document ?? document, storage, { signal })) {
      if (!object.stream) continue;
      try {
        for await (const chunk of (editedGraph?.document ?? document).objects.decodeStream(object.objectNumber, object.generationNumber, { stopBeforeImageCodec: true, rejectInvalidDistances: normalizeContent || options.streamDataMode === "uncompress" })) void chunk;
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
      const parts = splitPageOutputs(editedGraph?.document ?? document, storage, destination, options.splitPagesGroup, editedGraph ? [] : options.rotateSpecs, signal, normalizeContent, options.linearize, options.objectStreamsMode, options.qdf, options.streamDataMode, options.minVersion || options.forceVersion ? outputVersion : undefined);
      async function* entries() {
        // Preserve original Map insertion order when a split filename replaces
        // an input. Empty seed entries are discarded after staging.
        for (const [name, input] of inputs) if (input) yield { name, chunks: [] };
        let total = 0;
        for await (const part of parts) {
          async function* admitted() {
            let plaintext: PdfFileSource | undefined, failed = false;
            try {
              let chunks = part.chunks;
              if (outputEncryption) {
                plaintext = await PdfFileSource.fromStream(context.fs, storage.directory, chunks, { signal, maxInputBytes: limits.maxOutputBytes - total });
                chunks = encryptRetainedPdfChunks(plaintext, storage, { ...outputEncryption, signal, maxOutputBytes: limits.maxOutputBytes - total });
              }
              for await (const bytes of chunks) {
                if (bytes.length > limits.maxOutputBytes - total) throw new RangeError("Output byte limit exceeded");
                total += bytes.length; yield bytes;
              }
            } catch (error) { failed = true; throw error; }
            finally { await plaintext?.close().catch(error => { if (!failed) throw error; }); }
          }
          yield { name: part.name, chunks: admitted() };
        }
      }
      splitOutputs = await PdfStagedOutputs.create(storage, entries(), { signal, maxNameChars: Infinity });
      for await (const entry of splitOutputs.entries()) {
        if (!entry.size) continue;
        try { const path = resolvePath(context.cwd, entry.name); await context.fs.mkdir(resolvePath(path, ".."), { recursive: true, signal }); await publish(context, path, entry.contents(), signal); }
        catch (error) {
          signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error;
          return await diagnostic(`qpdf: open ${entry.name}: ${error.code === "ENOENT" ? "No such file or directory" : error.code}\n`);
        }
      }
      return await success();
    }
    const producer = saveRetainedDocumentChunks(editedGraph?.document ?? document, storage, { removeUnreferencedObjects: true, ...(editedGraph ? {} : { removeInfo, removeMetadata, removeStructure, removeAcroform, removePageLabels, rotations: rotations() }), signal, normalizeContent, ...(options.streamDataMode === "uncompress" ? { streamMode: "uncompress" } : {}), compressStreams: options.streamDataMode === "compress", qdf: options.qdf && !options.linearize, objectStreams: options.decrypt && inputEncryption ? "preserve" : options.objectStreamsMode, maxOutputBytes: limits.maxOutputBytes, ...(options.decrypt && inputEncryption && !selectionGraph ? { omitId: true } : {}), version: outputVersion, removeAdobeExtension: Boolean(options.forceVersion) || Number(outputVersion) >= 2 || Number(outputVersion) > Number(inputVersion) });
    try { output = await PdfFileSource.fromStream(context.fs, storage.directory, producer, { signal, maxInputBytes: limits.maxOutputBytes }); }
    finally { await producer.return(undefined); }
    if (outputEncryption) {
      const plaintext = output, config = outputEncryption;
      let encryptionFailed = false;
      try { output = await PdfFileSource.fromStream(context.fs, storage.directory, encryptRetainedPdfChunks(plaintext, storage, { ...config, signal, maxOutputBytes: limits.maxOutputBytes }), { signal, maxInputBytes: limits.maxOutputBytes }); }
      catch (error) { encryptionFailed = true; throw error; }
      finally { await plaintext.close().catch(error => { if (!encryptionFailed) throw error; }); }
    }
    if (destination === "-") { for await (const bytes of output.stream(0, output.size, signal)) await writeBytes(context.stdout, bytes, signal); }
    else {
      try { const path = resolvePath(context.cwd, destination); await context.fs.mkdir(resolvePath(path, ".."), { recursive: true, signal }); await publish(context, path, output.stream(0, output.size, signal), signal); }
      catch (error) {
        signal.throwIfAborted(); if (!(error instanceof Error) || !("code" in error)) throw error;
        return await diagnostic(`qpdf: open ${destination}: ${error.code === "ENOENT" ? "No such file or directory" : error.code}\n`);
      }
    }
    return await success();
  } catch (error) {
    failed = true;
    if (error instanceof PdfError && error.message.startsWith("Unsupported streaming PDF filter: ")) {
      throw new PdfError(error.code, `Unsupported PDF filter: ${error.message.slice("Unsupported streaming PDF filter: ".length)}`);
    }
    if (error instanceof PdfMissingAttachment) return await diagnostic(`qpdf: attachment ${error.key} not found\n`);
    if (error instanceof PdfDuplicateAttachment) return await diagnostic(`qpdf: duplicate attachment key ${error.key}\n`); if (error instanceof QpdfMissingInput || error instanceof QpdfMissingAttachment || error instanceof QpdfPasswordError) return await diagnostic(error.message); throw error; }
  finally {
    const results = await Promise.allSettled([jsonDocument?.close(), jsonOutput?.close(), splitOutputs?.close(), editedGraph?.close(), document?.close(), unrepairedDocument?.close(), repairedPages?.close(), selectionGraph?.close(), ...[...new Set([...inputs.values(), ...rebuilt, source, output])].map(input => input?.close())]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}

async function publish(context: CommandContext, path: string, chunks: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<void> {
  const fs = context.fs;
  const capabilities = await fs.capabilitiesFor?.(path, { signal, create: true, stagingAncestry: true }) ?? fs.capabilities;
  if (!capabilities.atomicFileStaging || !capabilities.retainedStagingWrite || !capabilities.retainedStagingCleanup || !capabilities.atomicStagingAncestry ||
      !fs.prepareStagingResolution || !fs.createStagedFile || !fs.publishStagedFile) {
    throw new FsError("ENOTSUP", { path, message: "PDF output requires retained atomic staging" });
  }
  const resolution = await fs.prepareStagingResolution(path, { signal });
  const directory = resolvePath(resolution.path, "..");
  const staging = await fs.createStagedFile(`${directory}/.pdf-${crypto.randomUUID()}`, "output", { type: "file", data: new Uint8Array() },
    { parent: resolution.parent, retainCleanup: true, signal });
  let failed = false;
  try {
    if (!staging.writer || !staging.cleanup) throw new FsError("ENOTSUP", { path, message: "PDF backend omitted retained staging handles" });
    for await (const bytes of chunks) await writeFileOutput({ ...context, signal }, bytes, data => staging.writer!.write(data, { signal }));
    const stat = await staging.writer.finish({ signal });
    await fs.publishStagedFile({ ...staging, file: { ...staging.file, stat } }, resolution.path,
      { parent: resolution.parent, destination: resolution.destination, ancestors: resolution.ancestors, commitGuard: resolution.validate, signal });
  } catch (failure) { failed = true; throw failure; } finally {
    const cleanup = async () => { try { await staging.cleanup?.remove(); } finally { await staging.cleanup?.close(); } };
    await cleanup().catch(failure => { if (!failed) throw failure; });
  }
}

