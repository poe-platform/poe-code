import { PdfFileSource, PdfMutableObjectStore, PdfRetainedDocument, dictGet, retainedCosObjects, type PdfCosNode, type PdfIndexStorage } from "@poe-code/pdf-ast";

export function canRecompressFlate(filters: readonly (PdfCosNode | undefined)[], decodeLevel: string): boolean {
  return decodeLevel !== "none" && filters.some(filter => filter?.kind === "name" && (filter.decoded === "FlateDecode" || filter.decoded === "Fl")) &&
    filters.every(filter => filter?.kind === "name" && (["FlateDecode", "Fl", "LZWDecode", "LZW", "ASCIIHexDecode", "AHx", "ASCII85Decode", "A85"].includes(filter.decoded) ||
      (decodeLevel !== "generalized" && (filter.decoded === "RunLengthDecode" || filter.decoded === "RL"))));
}

/** Decode eligible streams onto caller storage; the output writer compresses them. */
export async function recompressRetainedFlate(source: PdfRetainedDocument, storage: PdfIndexStorage, decodeLevel: string, signal: AbortSignal) {
  const store = new PdfMutableObjectStore(storage, { signal });
  let document: PdfRetainedDocument | undefined;
  async function close() {
    try { await document?.close(); } finally { await store.close(); }
  }
  try {
    for await (const object of retainedCosObjects(source, storage, { signal })) {
      if (object.stream && object.value.kind === "dict") {
        const filter = await source.lookup(dictGet(object.value, "Filter") ?? dictGet(object.value, "F"));
        const filters = [];
        for (const item of filter?.value.kind === "array" ? filter.value.items : [filter?.value]) filters.push((await source.lookup(item))?.value);
        if (canRecompressFlate(filters, decodeLevel)) {
          const decoded = await PdfFileSource.fromStream(storage.fs, storage.directory, source.objects.decodeStream(object.objectNumber, object.generationNumber), { signal, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}) });
          try {
            await store.set({ ...object, value: { ...object.value, entries: object.value.entries.filter(entry => !["Filter", "F", "DecodeParms", "DP", "Length"].includes(entry.key.decoded)) },
              stream: { decoded: true, length: decoded.size, chunks: decoded.stream(0, decoded.size, signal) } });
          } finally { await decoded.close(); }
          continue;
        }
      }
      await store.set(object);
    }
    document = await PdfRetainedDocument.openStore(store, storage, { ...source.crossReference, signal });
    return { document, close };
  } catch (error) { await close().catch(() => {}); throw error; }
}
