import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfError, PdfMemoryArena, PdfMutableObjectStore, PdfRetainedDocument, cosRef, dictGet, retainedCosObjects, type PdfCosNode } from "@poe-code/pdf-ast";
import { assembleStructure, type StructurePage } from "./assembly-structure.js";

type Storage = ConstructorParameters<typeof PdfMutableObjectStore>[0];

export async function assembleRetainedStructure<T>(output: PdfRetainedDocument, storage: Storage, groups: Iterable<{ input: T; pages: IntegerTable }>, open: (input: T) => Promise<PdfRetainedDocument>, signal: AbortSignal) {
  const store = new PdfMutableObjectStore(storage, { signal });
  const backing = new PagedStorage({ fs: storage.fs, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), cwd: storage.directory, env: {}, signal });
  const references = new IntegerTable(backing);
  const untagged = new Set<T>();
  let document: PdfRetainedDocument | undefined, copied = false, work = 0;
  async function close() {
    const results = await Promise.allSettled([document?.close(), store.close(), backing.close()]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
  try {
    for (const group of groups) {
      if (untagged.has(group.input)) continue;
      const source = await open(group.input), root = (await source.lookup(source.crossReference.rootRef))?.value;
      if (root?.kind !== "dict" || !dictGet(root, "StructTreeRoot")) {
        for await (const page of source.pages()) {
          if (await group.pages.get(BigInt(page.index)) === undefined) continue;
          if (dictGet(page.dict, "StructParents")) throw new PdfError("E_CAPABILITY", "Cannot preserve PDFtk tagged structure: page tags without StructTreeRoot");
          const annots = (await source.lookup(dictGet(page.dict, "Annots")))?.value;
          for (const ref of annots?.kind === "array" ? annots.items : []) {
            const annot = (await source.lookup(ref))?.value;
            if (annot?.kind === "dict" && dictGet(annot, "StructParent")) throw new PdfError("E_CAPABILITY", "Cannot preserve PDFtk tagged structure: annotation tags without StructTreeRoot");
          }
        }
        // The first occurrence contains every selected source page; later
        // occurrences only repeat those pages, including their annotations.
        untagged.add(group.input);
        continue;
      }
      if (!copied) {
        for await (const object of retainedCosObjects(output, storage, { signal })) await store.set(object);
        for await (const page of output.pages()) if (page.reference) await references.set(BigInt(page.index), BigInt(page.reference.objectNumber));
        copied = true;
      }
      const memory = new PdfMemoryArena(storage.memoryBudget);
      try {
        const pages: StructurePage[] = [];
        for await (const page of source.pages()) {
          const position = await group.pages.get(BigInt(page.index));
          if (position === undefined || !page.reference) continue;
          memory.retain(128);
          pages.push({ source: page.reference, target: cosRef(Number(await references.get(position - 1n))) });
        }
        const structure = assembleStructure(root, output.crossReference.rootRef, pages);
        let step = structure.next();
        while (!step.done) {
          signal.throwIfAborted(); if (++work % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
          memory.retain(256);
          const request = step.value;
          if ("source" in request) {
            let value: PdfCosNode | undefined;
            if (request.source) {
              const object = await source.lookup(request.node);
              if (object?.stream) throw new PdfError("E_CAPABILITY", "Cannot preserve PDFtk tagged structure: stream metadata");
              value = object?.value;
            } else {
              value = request.node;
              for (let depth = 0; value?.kind === "ref"; depth++) {
                if (depth > 128) throw new Error("Cannot preserve PDFtk tagged structure: cyclic output reference");
                value = (await store.get(value.objectNumber))?.value;
              }
            }
            memory.retain(value?.kind === "array" ? value.items.length * 16 : value?.kind === "dict" ? value.entries.length * 64 : 0);
            step = structure.next(value);
          } else {
            const reference = request.reference ?? await store.allocate();
            await store.set({ objectNumber: reference.objectNumber, generationNumber: reference.generationNumber, value: request.value });
            step = structure.next(reference);
          }
        }
      } finally { memory.close(); }
    }
    if (copied) document = await PdfRetainedDocument.openStore(store, storage, {
      version: output.crossReference.version, rootRef: output.crossReference.rootRef,
      ...(output.crossReference.infoRef ? { infoRef: output.crossReference.infoRef } : {}), signal,
    });
    return { document: document ?? output, close };
  } catch (error) { await close().catch(() => {}); throw error; }
}
