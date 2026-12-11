import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosBool, cosDict, cosName, cosString, dictSet } from "../ast.js";
import { walkRetainedFormFields } from "./retained-form-fields.js";

it("streams field summaries with buffered naming, inheritance and duplicate semantics", async () => {
  const original = PdfDocument.create(); original.addPage();
  const parent = original.cos.allocateObject(cosDict({ T: cosString("group"), FT: cosName("Tx"), V: cosString("inherited") }));
  const text = original.cos.allocateObject(cosDict({ T: cosString("text"), Parent: parent }));
  const check = original.cos.allocateObject(cosDict({ T: cosString("check"), FT: cosName("Btn"), V: cosBool(true) }));
  const choice = original.cos.allocateObject(cosDict({ T: cosString("choice"), FT: cosName("Ch"), V: cosArray([cosString("first"), cosName("second")]) }));
  dictSet(original.cos.resolveDict(parent)!, "Kids", cosArray([text, check, choice]));
  const widget = original.cos.allocateObject(cosDict({ T: cosString("widget"), FT: cosName("Tx"), V: cosString("value"), Kids: cosArray([cosDict({ Subtype: cosName("Widget") })]) }));
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", original.cos.allocateObject(cosDict({ Fields: cosArray([parent, widget, parent]) })));
  const input = original.save(), expected = PdfDocument.load(input).getFormFields().map(({ name, type, value }) => ({ name, type, value }));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input); const storage = { fs: fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  try { const actual = []; for await (const field of document.formFields()) actual.push(field); expect(actual).toEqual(expected); }
  finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([1024, 4096])("streams %i generated fields with bounded backing and slow consumption", async count => {
  const { cosRef } = await import("../ast.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); let outstanding = 0, peak = 0;
  const guarded = {...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
          expect(outstanding).toBe(0); outstanding += args[3].length; peak = Math.max(peak, args[3].buffer.byteLength); expect(peak).toBeLessThanOrEqual(16384);
          try { await Promise.resolve(); return await fs.write!(...args); } finally { outstanding -= args[3].length; }
        }};
  const document = { depthLimit: Infinity, crossReference: { rootRef: cosRef(1) }, async lookup(node: import("../ast.js").PdfCosNode | undefined) {
    if (node?.kind !== "ref") return node ? { value: node } : undefined;
    const treeIndex = node.objectNumber - 3;
    return { value: node.objectNumber === 1 ? cosDict({ AcroForm: cosRef(2) }) : node.objectNumber === 2 ? cosDict({ Fields: cosArray([cosRef(3)]) }) : treeIndex < count - 1 ? cosDict({ FT: cosName("Tx"), Kids: cosArray([cosRef(treeIndex * 2 + 4), cosRef(treeIndex * 2 + 5)]) }) : cosDict({ T: cosString(`field${treeIndex - count + 1}`), V: cosString("value") }) };
  } } as unknown as PdfRetainedDocument;
  let seen = 0;
  for await (const field of walkRetainedFormFields(document, { fs:guarded, directory: "/scratch" })) { expect(field).toEqual({ name: `field${seen++}`, type: "text", value: "value" }); await Promise.resolve(); }
  expect(seen).toBe(count); expect(peak).toBeGreaterThan(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["cycle", "cancel", "limit", "return"])("releases field traversal state after %s", async mode => {
  const { cosRef } = await import("../ast.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs: fs, directory: "/scratch" }, controller = new AbortController(), reason = new Error("cancel fields");
  const document = { depthLimit: Infinity, crossReference: { rootRef: cosRef(1) }, async lookup(node: import("../ast.js").PdfCosNode | undefined) {
    if (node?.kind !== "ref") return node ? { value: node } : undefined;
    if (node.objectNumber === 1) return { value: cosDict({ AcroForm: cosDict({ Fields: cosArray([cosRef(2), cosRef(3)]) }) }) };
    return { value: cosDict({ T: cosString("field"), FT: cosName("Tx"), ...(node.objectNumber === 2 && mode === "cycle" ? { Kids: cosArray([cosRef(2)]) } : {}) }) };
  } } as unknown as PdfRetainedDocument;
  if (mode === "cancel") controller.abort(reason);
  const output = walkRetainedFormFields(document, storage, { signal: controller.signal, ...(mode === "limit" ? { maxStagingBytes: 1 } : {}) });
  if (mode === "cancel" || mode === "limit") await expect((async () => { for await (const ignored of output) void ignored; })()).rejects.toThrow(mode === "cancel" ? "cancel fields" : "limit");
  else if (mode === "return") { expect((await output.next()).done).toBe(false); await output.return(undefined); }
  else { const fields = []; for await (const field of output) fields.push(field); expect(fields).toHaveLength(1); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("closes a suspended field iterator with its document", async () => {
  const original = PdfDocument.create(); original.addPage();
  dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([cosDict({ T: cosString("field"), FT: cosName("Tx") })]) }));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, { fs: fs, directory: "/scratch" });
  const fields = document.formFields(); expect((await fields.next()).value).toMatchObject({ name: "field" });
  await document.close(); expect((await fields.next()).done).toBe(true); await source.close();
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

// Exercise external spill with an explicit one-page budget.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const storage = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...storage, PagedStorage: class extends storage.PagedStorage {
    constructor(...args: ConstructorParameters<typeof storage.PagedStorage>) { super(args[0], args[1] ?? 1, args[2]); }
  } };
});
