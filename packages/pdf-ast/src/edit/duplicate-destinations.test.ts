import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictGet } from "../ast.js";
import { serializeCosDocument } from "../cos/writer.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { createRetainedPageCopy } from "./retained-page-copy.js";

// Nonzero generations distinguish real destinations from stale references.
const input = serializeCosDocument({ rootRef: cosRef(1), version: "1.7", objects: [
  { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
  { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(2), Kids: cosArray([cosRef(3, 2), cosRef(4, 7)]) }) },
  ...[3, 4].map(objectNumber => ({ objectNumber, generationNumber: objectNumber === 3 ? 2 : 7, value: cosDict({
    Type: cosName("Page"), Parent: cosRef(2), MediaBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))),
    Annots: cosArray([cosDict({ Subtype: cosName("Link"), Dest: cosArray([cosRef(4, 7), cosName("Fit")]) }),
      cosDict({ Subtype: cosName("Link"), A: cosDict({ S: cosName("GoTo"), D: cosArray([cosRef(4, 7), cosName("Fit")]) }) }),
      cosDict({ Subtype: cosName("Link"), Dest: cosArray([cosRef(4, 6), cosName("Fit")]) })])
  }) }))
] });

for (const mode of ["buffered", "reserved", "reserved-batches", "retained", "batches", "positions"] as const) {
  for (const indices of (mode === "batches" ? [[1, 0, 1], [0]] : [[1, 0, 1], [0, 1, 1], [0]])) it(`keeps first-copy destinations and rejects stale references (${mode}, ${indices})`, async () => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const storage = { fs, directory: "/scratch" };
    async function copy(bytes: Uint8Array, selection: number[]) {
      if (mode === "buffered") {
        const result = PdfDocument.create(); result.copyPagesFrom(PdfDocument.load(bytes), selection); return result.save();
      }
      if (mode === "reserved" || mode === "reserved-batches") {
        const source = PdfDocument.load(bytes), result = PdfDocument.create();
        const references = selection.map(() => result.cos.allocateObject({ kind: "null" }));
        let offset = 0;
        for (const batch of mode === "reserved" ? [selection] : selection.map(index => [index])) {
          const pageReferences = references.slice(offset, offset + batch.length);
          for (const ignored of result.copyPagesFromSteps(source, batch, { pageReferences, pageDestination: index => references[selection.indexOf(index)] })) { /* drain cooperative work */ }
          offset += batch.length;
        }
        return result.save();
      }
      await writeFuseFile(fs, "/input", bytes);
      const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
      const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
      const pageMap = new IntegerTable(backing);
      try {
        const batches = mode === "batches" || mode === "positions" ? selection.map(index => [index]) : [selection];
        const copied = await createRetainedPageCopy(batches.map(indices => ({ document, indices, pageMap,
          ...(mode === "positions" ? { pageDestination: (index: number) => { const position = selection.indexOf(index); return position < 0 ? undefined : position; } } : {})
        })), storage);
        try { const chunks = []; for await (const chunk of copied.chunks()) chunks.push(chunk); return new Uint8Array(Buffer.concat(chunks)); }
        finally { await copied.close(); }
      } finally { await document.close(); await source.close(); await backing.close(); }
    }
    function verify(bytes: Uint8Array, target: number, count: number) {
      const doc = PdfDocument.load(bytes), expected = target < 0 ? { kind: "null" } : { kind: "ref", objectNumber: doc.getPage(target).ref.objectNumber, generationNumber: 0 };
      for (const page of doc.getPages()) {
        const annots = doc.cos.resolveArray(dictGet(page.dict, "Annots"))!;
        const direct = doc.cos.resolveDict(annots.items[0])!, action = doc.cos.resolveDict(annots.items[1])!, stale = doc.cos.resolveDict(annots.items[2])!;
        expect(doc.cos.resolveArray(dictGet(direct, "Dest"))!.items[0]).toMatchObject(expected);
        expect(doc.cos.resolveArray(dictGet(doc.cos.resolveDict(dictGet(action, "A"))!, "D"))!.items[0]).toMatchObject(expected);
        expect(doc.cos.resolveArray(dictGet(stale, "Dest"))!.items[0]).toMatchObject({ kind: "null" });
      }
      expect(doc.getPageCount()).toBe(count);
      expect([...doc.cos.objects.values()].filter(({ value }) => {
        const type = value.kind === "dict" ? dictGet(value, "Type") : undefined;
        return type?.kind === "name" && type.decoded === "Page";
      })).toHaveLength(count);
    }
    const duplicated = await copy(input, indices);
    verify(duplicated, indices.indexOf(1), indices.length);
    if (indices.length > 1) verify(await copy(duplicated, [0, 1]), indices.indexOf(1), 2);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
