import { retainedSharedResources } from "./shared-resources.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { editRetainedDocument, PdfError, PdfPasswordError, PdfRetainedDocument, createRetainedPageCopy, type PdfRetainedPageCopy, retainedCosObjects, type PdfFileSource, type PdfIndexStorage, type PdfRetainedPageSelection } from "@poe-code/pdf-ast";
import { iterateQpdfPageRange } from "./page-range.js";
import { QpdfInvalidDocument, retainedQpdfDocumentError } from "./document-validation.js";
import type { RetainedQpdfOptions } from "./retained.js";

export class QpdfMissingInput extends Error {
  constructor(file: string) { super(`qpdf: cannot open ${file}\n`); }
}

export class QpdfPasswordError extends Error {
  constructor(file: string) { super(`qpdf: ${file}: invalid password\n`); }
}

async function validate(document: PdfRetainedDocument, storage: PdfIndexStorage, signal: AbortSignal, file: string | undefined): Promise<number> {
  const error = await retainedQpdfDocumentError(document);
  if (error) throw new QpdfInvalidDocument(`qpdf: ${file ?? "empty"}: ${error}\n`);
  for await (const object of retainedCosObjects(document, storage, { signal })) {
    if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
  }
  let count = 0; for await (const ignored of document.pages()) { void ignored; count++; }
  return count;
}

/** Consume source documents sequentially. Inactive inputs keep their acquired
 * handles, but release range caches and all document/index/decoder ownership. */
export async function copyQpdfSelections(base: PdfRetainedDocument, source: PdfFileSource, inputs: ReadonlyMap<string, PdfFileSource | undefined>,
  storage: PdfIndexStorage, options: RetainedQpdfOptions, signal: AbortSignal, onWarning: (message: string, file: string | undefined) => void): Promise<PdfRetainedPageCopy> {
  const primaryPageCount = await validate(base, storage, signal, options.inputFile);
  const backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const primaryPages = new IntegerTable(backing);
  let active: PdfRetainedDocument | undefined = base, activeInput = source, activePassword = options.password;
  async function closeActive() {
    const document = active; active = undefined;
    try { await document?.close(); }
    finally { await activeInput.releaseCache(); }
  }
  async function acquire(input: PdfFileSource, password: string | Uint8Array | undefined, file: string | undefined) {
    if (active && activeInput === input && activePassword === password) return active;
    await closeActive(); activeInput = input; activePassword = password;
    return active = await PdfRetainedDocument.open(input, storage, { encryptionKey: input === source && password === options.password ? options.encryptionKey : undefined, onWarning: message => onWarning(message, file), signal, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xref: { xrefMode: "qpdf" }, ...(password === undefined ? {} : { password }) });
  }
  async function* selections(): AsyncGenerator<PdfRetainedPageSelection> {
    for (const spec of options.pageSpecs) {
      signal.throwIfAborted();
      const key = spec.file === "." ? options.inputFile : spec.file, input = key === undefined ? undefined : key === options.inputFile ? source : inputs.get(key);
      if (!input) throw new QpdfMissingInput(spec.file);
      try {
        const password = spec.password ?? options.password;
        const document = await acquire(input, password, key);
        // The primary input was already fully validated before copying its
        // metadata. A changed password still opens an authenticated reader.
        const count = input === source && password === options.password
          ? primaryPageCount : await validate(document, storage, signal, key);
        function* indices() { for (const page of iterateQpdfPageRange(spec.range, count, key)) yield page - 1; }
        yield { document, indices: indices(), ...(key === options.inputFile ? { pageMap: primaryPages } : {}) };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PdfPasswordError) throw new QpdfPasswordError(key ?? spec.file);
        if (error instanceof PdfError && error.code === "E_PARSE") throw new QpdfInvalidDocument(`qpdf: ${key ?? spec.file}: ${error.message}\n`);
        throw error;
      }
    }
  }
  const collated = options.collateCounts !== undefined && options.pageSpecs.length > 1;
  const selected = collated ? collatedSelections(source, inputs, storage, options, signal, primaryPages, onWarning) : selections();
  async function* withPrimaryInformation(): AsyncGenerator<PdfRetainedPageSelection> {
    if (!options.emptyInput) yield { document: base, indices: [] };
    if (collated) await closeActive();
    for await (const selection of selected) {
      const prune = options.removeUnreferencedResources === "yes" || (options.removeUnreferencedResources === "auto" && await retainedSharedResources(selection.document, storage, signal));
      if (!prune) { yield selection; continue; }
      const edited = await editRetainedDocument(selection.document, storage, { removeUnreferencedResources: true, signal });
      try { yield { ...selection, document: edited.document }; }
      finally { await edited.close(); }
    }
    if (!options.emptyInput) yield { document: await acquire(source, options.password, options.inputFile), indices: [], pageMap: primaryPages, copyCatalog: true };
  }
  let failed = false;
  try { return await createRetainedPageCopy(withPrimaryInformation(), storage, { ...(options.emptyInput ? { metadata: {} } : { preserveInfo: true }), signal, selectPageLabels: "qpdf" }); }
  catch (error) { failed = true; throw error; }
  finally {
    const results = await Promise.allSettled([closeActive(), backing.close()]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}

/** Keep only range cursors between batches. Reopening uses the acquired file
 * identity, so inactive documents retain neither object indexes nor decoders.
 * Each yielded batch deliberately starts a new object-copy mapping, matching
 * the ordinary qpdf collator even when pages share fonts or image resources. */
async function* collatedSelections(source: PdfFileSource, inputs: ReadonlyMap<string, PdfFileSource | undefined>, storage: PdfIndexStorage,
  options: RetainedQpdfOptions, signal: AbortSignal, primaryPages: IntegerTable, onWarning: (message: string, file: string | undefined) => void): AsyncGenerator<PdfRetainedPageSelection> {
  const backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal });
  let failed = false;
  const states: { file: string | undefined; primary: boolean; resources: IntegerTable; input: PdfFileSource; password: string | Uint8Array | undefined; indices: Generator<number, void, void>; next: IteratorResult<number, void> }[] = [];
  try {
    for (const spec of options.pageSpecs) {
      signal.throwIfAborted();
      const key = spec.file === "." ? options.inputFile : spec.file, input = key === undefined ? undefined : key === options.inputFile ? source : inputs.get(key);
      if (!input) throw new QpdfMissingInput(spec.file);
      const password = spec.password ?? options.password;
      let document: PdfRetainedDocument | undefined, failed = false;
      try {
        document = await PdfRetainedDocument.open(input, storage, { encryptionKey: input === source && password === options.password ? options.encryptionKey : undefined, onWarning: message => onWarning(message, key), signal, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xref: { xrefMode: "qpdf" }, ...(password === undefined ? {} : { password }) });
        const indices = iterateQpdfPageRange(spec.range, await validate(document, storage, signal, key), key);
        const next = options.collateCounts![states.length % options.collateCounts!.length] === 0 ? indices.return() : indices.next();
        states.push({ file: key, primary: key === options.inputFile, resources: new IntegerTable(backing), input, password, indices, next });
      } catch (error) {
        failed = true;
        signal.throwIfAborted();
        if (error instanceof PdfPasswordError) throw new QpdfPasswordError(key ?? spec.file);
        if (error instanceof PdfError && error.code === "E_PARSE") throw new QpdfInvalidDocument(`qpdf: ${key ?? spec.file}: ${error.message}\n`);
        throw error;
      }
      finally {
        const closed = await Promise.allSettled([document?.close()]);
        const cleared = await Promise.allSettled([input.releaseCache()]);
        if (!failed) for (const result of [...closed, ...cleared]) if (result.status === "rejected") await Promise.reject(result.reason);
      }
    }
    while (states.some(state => !state.next.done)) for (const [index, state] of states.entries()) {
      signal.throwIfAborted(); if (state.next.done) continue;
      let document: PdfRetainedDocument | undefined, failed = false;
      try {
        document = await PdfRetainedDocument.open(state.input, storage, { encryptionKey: state.input === source && state.password === options.password ? options.encryptionKey : undefined, onWarning: message => onWarning(message, state.file), signal, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xref: { xrefMode: "qpdf" }, ...(state.password === undefined ? {} : { password: state.password }) });
        function* batch() {
          for (let count = 0; count < options.collateCounts![index % options.collateCounts!.length]! && !state.next.done; count++) {
            const page = state.next.value; state.next = state.indices.next(); yield page - 1;
          }
        }
        yield { document, indices: batch(), ...(state.primary ? { pageMap: primaryPages } : {}), resourceState: {
          async has(index) { return await state.resources.get(BigInt(index)) !== undefined; },
          async add(index) { await state.resources.set(BigInt(index), 1n); },
        } };
      } catch (error) { failed = true; throw error; }
      finally {
        const closed = await Promise.allSettled([document?.close()]);
        const cleared = await Promise.allSettled([state.input.releaseCache()]);
        if (!failed) for (const result of [...closed, ...cleared]) if (result.status === "rejected") await Promise.reject(result.reason);
      }
    }
  } catch (error) { failed = true; throw error; }
  finally { await backing.close().catch(error => { if (!failed) return Promise.reject(error); }); }
}
