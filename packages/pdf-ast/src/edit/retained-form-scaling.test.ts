import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { cosArray, cosDict, cosName, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { setDocumentFormField } from "./forms.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";
import { editRetainedDocument } from "./retained-graph.js";

it.each([false, true])("bounds existing-field lookup growth (all updates: %s)", async all => {
  async function measure(count: number) {
    const input = PdfDocument.create(); input.addPage();
    const fields = Array.from({ length: count }, (_, i) => input.cos.allocateObject(cosDict({ T: cosString(`field${i}`), FT: cosName("Tx") })));
    dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields) }));
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input.save());
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
    const get = vi.spyOn(PdfMutableObjectStore.prototype, "get");
    try {
      const edited = await editRetainedDocument(document, storage, { formUpdates: fields.flatMap((_, i) => all || i === count - 1 ? [{ name: `field${i}`, value: `value${i}` }] : []) });
      const calls = get.mock.calls.length;
      try {
        for (let i = 0; i < count; i++) {
          const field = (await edited.document.lookup(fields[i]))!.value;
          expect(field.kind).toBe("dict");
          if (field.kind === "dict") { const value = dictGet(field, "V"); expect(value?.kind === "string" ? decodePdfString(value) : undefined).toBe(all || i === count - 1 ? `value${i}` : undefined); }
        }
      } finally { await edited.close(); }
      return calls;
    } finally { get.mockRestore(); await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); }
  }
  const small = await measure(16), large = await measure(32);
  expect(large).toBeLessThan(small * 2.5);
});

it.each([false, true])("preserves ordered updates to hierarchical duplicates and widgets (direct: %s)", async direct => {
  const input = PdfDocument.create(); input.addPage();
  const field = () => {
    const value = cosDict({ T: cosString("child"), Kids: cosArray([
      input.cos.allocateObject(cosDict({ Subtype: cosName("Widget") })),
      input.cos.allocateObject(cosDict({ Subtype: cosName("Widget") }))
    ]) });
    return direct ? value : input.cos.allocateObject(value);
  };
  const parent = input.cos.allocateObject(cosDict({ T: cosString("parent"), FT: cosName("Tx"), Kids: cosArray([field(), field()]) }));
  dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([parent]) }));
  const bytes = input.save(), expected = PdfDocument.load(bytes);
  const updates = [{ name: "parent.child", value: "first" }, { name: "new", value: "created" },
    { name: "parent.child", value: true }, { name: "parent.child", value: "Off" }, { name: "new", value: "last" }];
  for (const update of updates) setDocumentFormField(expected.cos, update.name, update.value);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  async function* stream() { for (const update of updates) { await Promise.resolve(); yield update; } }
  try {
    const edited = await editRetainedDocument(document, storage, { formUpdates: stream() });
    try {
      const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected.save());
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
