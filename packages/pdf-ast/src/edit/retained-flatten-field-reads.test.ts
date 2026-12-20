import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { retainedCosObjects } from "../cos/retained-objects.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { flattenDocumentFormFields } from "./forms.js";
import { flattenRetainedForms } from "./retained-flatten-forms.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each([4, 16].flatMap(count => ["Fields", "Kids", "indirect-array"].map(owner => ({ count, owner }))))(
  "reads the $owner list a constant number of times for $count fields", async ({ count, owner }) => {
    const doc = PdfDocument.create(), pages = [doc.addPage([200, 200]), doc.addPage([200, 200])];
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }));
    const fields = Array.from({ length: count }, (_, i) => {
      const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode(`BT /F1 10 Tf 0 5 Td (marker${i}) Tj ET\n`), {
        compress: false, dict: cosDict({ BBox: cosArray([0, 0, 100, 20].map(v => cosNumber(v))), Resources: cosDict({ Font: cosDict({ F1: font }) }) })
      }));
      return doc.cos.allocateObject(cosDict({ T: cosString(`field${i}`), FT: cosName("Tx"), V: cosString(`marker${i}`),
        Subtype: cosName("Widget"), Rect: cosArray([10, (i >> 1) * 20, 110, (i >> 1) * 20 + 20].map(v => cosNumber(v))), AP: cosDict({ N: appearance }) }));
    });
    pages.forEach((page, i) => dictSet(page.pageDict, "Annots", cosArray(fields.filter((_, j) => j % 2 === i))));
    const list = cosArray(fields);
    const listOwner = doc.cos.allocateObject(owner === "indirect-array" ? list : cosDict({ [owner]: list }));
    const form = owner === "Fields" ? listOwner : doc.cos.allocateObject(cosDict({ Fields: owner === "Kids" ? cosArray([listOwner]) : listOwner }));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", form);
    const bytes = doc.save(), expected = PdfDocument.load(bytes);
    flattenDocumentFormFields(expected.cos);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");await writeFuseFile(fs, "/input", bytes);
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const input = await PdfRetainedDocument.open(source, storage), store = new PdfMutableObjectStore(storage);
    let document: PdfRetainedDocument | undefined;
    try {
      for await (const object of retainedCosObjects(input, storage)) await store.set(object);
      const options = { rootRef: input.crossReference.rootRef, version: input.crossReference.version,
        ...(input.crossReference.infoRef ? { infoRef: input.crossReference.infoRef } : {}) };
      document = await PdfRetainedDocument.openStore(store, storage, options);
      const get = store.get.bind(store);let fullLists = 0;
      store.get = async (...args) => {
        const object = await get(...args);
        if (object?.objectNumber === listOwner.objectNumber) {
          const value = object.value.kind === "dict" ? dictGet(object.value, owner) : object.value;
          if (value?.kind === "array" && value.items.length === count) fullLists++;
        }
        return object;
      };
      await flattenRetainedForms(document, store, storage, new AbortController().signal);
      store.get = get;
      expect(fullLists).toBeLessThanOrEqual(2);
      await document.close();
      document = await PdfRetainedDocument.openStore(store, storage, options);
      const chunks = [];
      for await (const chunk of saveRetainedDocumentChunks(document, storage)) chunks.push(chunk);
      const output = new Uint8Array(Buffer.concat(chunks));
      expect(Buffer.from(output).equals(Buffer.from(expected.save()))).toBe(true);
      const flattened = PdfDocument.load(output);
      expect(flattened.getFormFields()).toEqual([]);
      for (let i = 0; i < pages.length; i++) {
        const page = flattened.getPage(i);
        expect(dictGet(page.pageDict, "Annots")).toMatchObject({ kind: "array", items: [] });
        expect(page.extractText().trim().split(/\s+/).sort()).toEqual(fields.flatMap((_, j) => j % 2 === i ? [`marker${j}`] : []).sort());
      }
    } finally { await document?.close();await store.close();await input.close();await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
);
