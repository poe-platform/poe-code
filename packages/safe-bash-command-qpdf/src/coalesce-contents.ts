import { PdfFileSource, PdfMutableObjectStore, PdfRetainedDocument, cosDict, dictGet, dictSet, retainedCosObjects, type PdfIndexStorage } from "@poe-code/pdf-ast";

/** Join page arrays on caller storage without changing shared source streams. */
export async function coalesceRetainedContents(source: PdfRetainedDocument, storage: PdfIndexStorage, signal: AbortSignal) {
  const store = new PdfMutableObjectStore(storage, { signal });
  let document: PdfRetainedDocument | undefined;
  async function close() {
    try { await document?.close(); } finally { await store.close(); }
  }
  try {
    for await (const object of retainedCosObjects(source, storage, { signal })) await store.set(object);
    for await (const page of source.pages()) {
      signal.throwIfAborted();
      const contents = await source.lookup(dictGet(page.dict, "Contents"), undefined, ["Contents"]);
      if (contents?.value.kind !== "array" || !page.reference) continue;
      const staged = await PdfFileSource.fromStream(storage.fs, storage.directory, page.streamContents(), { signal, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}) });
      try {
        const reference = await store.allocate();
        await store.set({ objectNumber: reference.objectNumber, generationNumber: reference.generationNumber, value: cosDict({}),
          stream: { decoded: true, length: staged.size, chunks: staged.stream(0, staged.size, signal) } });
        dictSet(page.dict, "Contents", reference);
        await store.set({ objectNumber: page.reference.objectNumber, generationNumber: page.reference.generationNumber, value: page.dict });
      } finally { await staged.close(); }
    }
    document = await PdfRetainedDocument.openStore(store, storage, { ...source.crossReference, signal });
    return { document, close };
  } catch (error) { await close().catch(() => {}); throw error; }
}
