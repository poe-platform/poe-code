import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const direct of [false, true]) {
  it.each([false, true])(`reads form defaults without reparsing the field list per appearance (direct=${direct}, all=%s)`, async all => {
    async function measure(count: number) {
      const input = PdfDocument.create(), page = input.addPage([240, 700]);
      const fields = Array.from({ length: count }, (_, i) => input.cos.allocateObject(cosDict({
        T: cosString(`field${i}`), FT: cosName("Tx"), Subtype: cosName("Widget"),
        Rect: cosArray([10, i * 20, 230, i * 20 + 18].map(v => cosNumber(v)))
      })));
      const form = cosDict({ Fields: cosArray(fields), DA: cosString("/Shared 9 Tf 0.2 0.3 0.4 rg"),
        DR: cosDict({ Font: cosDict({ Shared: input.cos.allocateObject(cosDict({
          Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier")
        })) }) }) });
      dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", direct ? form : input.cos.allocateObject(form));
      dictSet(page.pageDict, "Annots", cosArray(fields));
      const bytes = input.save(), expected = PdfDocument.load(bytes);
      const updates = fields.flatMap((_, i) => all || i % 2 === 0 ? [{ name: `field${i}`, value: `value${i}` }] : []);
      for (const update of updates) expected.setFormField(update.name, update.value);
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
      const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
      let loads = 0, references = 0;
      const originalGet = PdfMutableObjectStore.prototype.get;
      const get = vi.spyOn(PdfMutableObjectStore.prototype, "get").mockImplementation(async function (this: PdfMutableObjectStore, ...args) {
        const object = await originalGet.apply(this, args);
        if (object?.value.kind === "dict") {
          const form = direct ? dictGet(object.value, "AcroForm") : object.value;
          const fields = form?.kind === "dict" ? dictGet(form, "Fields") : undefined;
          if (fields?.kind === "array") { loads++; references += fields.items.length; }
        }
        return object;
      });
      try {
        const edited = await editRetainedDocument(document, storage, { formUpdates: updates });
        get.mockRestore();
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          const result = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
          for (let i = 0; i < count; i++) {
            const field = result.cos.resolveDict(fields[i])!, value = dictGet(field, "V");
            expect(value?.kind === "string" ? decodePdfString(value) : undefined).toBe(all || i % 2 === 0 ? `value${i}` : undefined);
          }
          expect(result.save()).toEqual(expected.save());
        } finally { await edited.close(); }
        return { loads, references };
      } finally { get.mockRestore(); await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); }
    }
    const small = await measure(10), large = await measure(20);
    expect(large.loads).toBe(small.loads);
    expect(large.references).toBe(small.references * 2);
  });
}
