import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfPasswordError, PdfRetainedDocument, createRetainedPageCopy, type PdfRetainedPageCopy, retainedCosObjects, type PdfFileSource, type PdfIndexStorage, type PdfRetainedPageSelection } from "@poe-code/pdf-ast";
import { iterateQpdfPageRange } from "./page-range.js";
import type { RetainedQpdfOptions } from "./retained.js";

export class QpdfMissingInput extends Error {
  constructor(file: string) { super(`qpdf: cannot open ${file}\n`); }
}

export class QpdfPasswordError extends Error {
  constructor(file: string) { super(`qpdf: ${file}: invalid password\n`); }
}

async function validate(document: PdfRetainedDocument, storage: PdfIndexStorage, signal: AbortSignal): Promise<number> {
  for await (const object of retainedCosObjects(document, storage, { signal })) {
    if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
  }
  let count = 0; for await (const ignored of document.pages()) { void ignored; count++; }
  return count;
}

/** Consume source documents sequentially. Inactive inputs keep their acquired
 * handles, but release range caches and all document/index/decoder ownership. */
export async function copyQpdfSelections(base: PdfRetainedDocument, source: PdfFileSource, inputs: ReadonlyMap<string, PdfFileSource | undefined>,
  storage: PdfIndexStorage, options: RetainedQpdfOptions, signal: AbortSignal): Promise<PdfRetainedPageCopy> {
  const primaryPageCount = await validate(base, storage, signal);
  const backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const primaryPages = new IntegerTable(backing);
  async function* selections(): AsyncGenerator<PdfRetainedPageSelection> {
    for (const spec of options.pageSpecs) {
      signal.throwIfAborted();
      const key = spec.file === "." ? options.inputFile : spec.file, input = key === undefined ? undefined : inputs.get(key);
      if (!input) throw new QpdfMissingInput(spec.file);
      let document: PdfRetainedDocument | undefined, failed = false;
      try {
        const password = spec.password ?? options.password;
        document = await PdfRetainedDocument.open(input, storage, { signal, recovery: "repair", ...(password === undefined ? {} : { password }) });
        // The primary input was already fully validated before copying its
        // metadata. Reopening it must still check the password, but must not
        // scan every unrelated object again for each selection range.
        const count = input === source && password === options.password
          ? primaryPageCount : await validate(document, storage, signal);
        function* indices() { for (const page of iterateQpdfPageRange(spec.range, count, key)) yield page - 1; }
        yield { document, indices: indices(), ...(key === options.inputFile ? { pageMap: primaryPages } : {}) };
      } catch (error) {
        failed = true;
        if (error instanceof PdfPasswordError) throw new QpdfPasswordError(key ?? spec.file);
        throw error;
      }
      finally {
        const closed = await Promise.allSettled([document?.close()]);
        const cleared = await Promise.allSettled([input.releaseCache()]);
        if (!failed) for (const result of [...closed, ...cleared]) if (result.status === "rejected") await Promise.reject(result.reason);
      }
    }
  }
  const selected = options.collateCounts !== undefined && options.pageSpecs.length > 1
    ? collatedSelections(inputs, storage, options, signal, primaryPages) : selections();
  async function* withPrimaryInformation(): AsyncGenerator<PdfRetainedPageSelection> {
    if (!options.emptyInput) yield { document: base, indices: [] };
    await base.close(); await source.releaseCache();
    yield* selected;
    if (!options.emptyInput) {
      const document = await PdfRetainedDocument.open(source, storage, { signal, recovery: "repair", ...(options.password === undefined ? {} : { password: options.password }) });
      let failed = false;
      try { yield { document, indices: [], pageMap: primaryPages, copyCatalog: true }; }
      catch (error) { failed = true; throw error; }
      finally {
        const results = await Promise.allSettled([document.close(), source.releaseCache()]);
        if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
      }
    }
  }
  let failed = false;
  try { return await createRetainedPageCopy(withPrimaryInformation(), storage, { ...(options.emptyInput ? { metadata: {} } : { preserveInfo: true }), signal, selectPageLabels: true }); }
  catch (error) { failed = true; throw error; }
  finally { await backing.close().catch(error => { if (!failed) throw error; }); }
}

/** Keep only range cursors between batches. Reopening uses the acquired file
 * identity, so inactive documents retain neither object indexes nor decoders.
 * Each yielded batch deliberately starts a new object-copy mapping, matching
 * the ordinary qpdf collator even when pages share fonts or image resources. */
async function* collatedSelections(inputs: ReadonlyMap<string, PdfFileSource | undefined>, storage: PdfIndexStorage,
  options: RetainedQpdfOptions, signal: AbortSignal, primaryPages: IntegerTable): AsyncGenerator<PdfRetainedPageSelection> {
  const backing = new PagedStorage({ fs: storage.fs, cwd: storage.directory, env: {}, signal });
  let failed = false;
  const states: { primary: boolean; resources: IntegerTable; input: PdfFileSource; password: string | undefined; indices: Generator<number, void, void>; next: IteratorResult<number, void> }[] = [];
  try {
    for (const spec of options.pageSpecs) {
      signal.throwIfAborted();
      const key = spec.file === "." ? options.inputFile : spec.file, input = key === undefined ? undefined : inputs.get(key);
      if (!input) throw new QpdfMissingInput(spec.file);
      const password = spec.password ?? options.password;
      let document: PdfRetainedDocument | undefined, failed = false;
      try {
        document = await PdfRetainedDocument.open(input, storage, { signal, recovery: "repair", ...(password === undefined ? {} : { password }) });
        const indices = iterateQpdfPageRange(spec.range, await validate(document, storage, signal), key);
        const next = options.collateCounts![states.length % options.collateCounts!.length] === 0 ? indices.return() : indices.next();
        states.push({ primary: key === options.inputFile, resources: new IntegerTable(backing), input, password, indices, next });
      } catch (error) {
        failed = true;
        if (error instanceof PdfPasswordError) throw new QpdfPasswordError(key ?? spec.file);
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
        document = await PdfRetainedDocument.open(state.input, storage, { signal, recovery: "repair", ...(state.password === undefined ? {} : { password: state.password }) });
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
