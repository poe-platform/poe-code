import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, PdfMemoryBudget, createRetainedPageCopy, dictGet } from "../index.js";


// veraPDF PDF_UA-1/7.15 XFA/7.15-t01-fail-a.pdf after a rotate/inverse rewrite.
// Clean xref, empty traditional Fields, and live XFA packets; SHA-256:
// 699db731485e25e596f03a798031eba4421daf792e6e4bfbbf6eda5fd2f7a223
const input = new Uint8Array(readFileSync(new URL("../../../../tests/fixtures/media/xfa-empty-fields.pdf", import.meta.url)));
const diagnostic = "PDF page assembly with XFA forms is unsupported";

it("refuses buffered copying before changing the destination graph", () => {
  const source = PdfDocument.load(input), target = PdfDocument.create();
  const form = source.cos.resolveDict(dictGet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm"))!;
  expect(source.cos.resolveArray(dictGet(form, "Fields"))!.items).toEqual([]);
  expect(source.cos.resolveArray(dictGet(form, "XFA"))!.items.length).toBeGreaterThan(0);
  const before = target.save();
  expect(() => target.copyPagesFrom(source, [0])).toThrow(diagnostic);
  expect(target.save()).toEqual(before);
});

it("allows catalog-preserving extraction, refuses assembly, and releases caller-budgeted storage", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), storage = { fs, directory: "/scratch", memoryBudget };
  const file = await PdfFileSource.open(fs, "/in.pdf"), document = await PdfRetainedDocument.open(file, storage);
  try {
    await expect(createRetainedPageCopy(document, [0], storage)).rejects.toMatchObject({ code: "E_CAPABILITY", message: diagnostic });
    const copy = await createRetainedPageCopy(document, [0], storage, { preserveCatalog: true });
    try {
      const extracted = await copy.openDocument();
      const catalog = (await extracted.lookup(extracted.crossReference.rootRef))!.value;
      expect(catalog.kind).toBe("dict");
      if (catalog.kind !== "dict") throw new Error("Expected catalog");
      const form = (await extracted.lookup(dictGet(catalog, "AcroForm")))!.value;
      expect(form.kind).toBe("dict");
      if (form.kind !== "dict") throw new Error("Expected form");
      expect((await extracted.lookup(dictGet(form, "XFA")))!.value.kind).toBe("array");
    } finally { await copy.close(); }
    const controller = new AbortController(), reason = new Error("cancel XFA copy"); controller.abort(reason);
    await expect(createRetainedPageCopy(document, [0], storage, { signal: controller.signal })).rejects.toBe(reason);
  } finally { await document.close(); await file.close(); }
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  expect(memoryBudget.liveBytes).toBe(0);
  await fs.destroy();
});

it("explicitly omits XFA when assembling rendered pages", async () => {
  const source = PdfDocument.load(input), target = PdfDocument.create();
  for (const step of target.copyPagesFromSteps(source, [0], { omitXfa: true })) void step;
  expect(target.pageCount).toBe(1);
  expect(dictGet(target.cos.resolveDict(target.cos.rootRef)!, "AcroForm")).toBeUndefined();
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const file = await PdfFileSource.open(fs, "/in.pdf"), storage = { fs, directory: "/scratch" };
  const document = await PdfRetainedDocument.open(file, storage);
  try {
    const copy = await createRetainedPageCopy(document, [0], storage, { omitXfa: true });
    try {
      const output = await copy.openDocument();
      const catalog = (await output.lookup(output.crossReference.rootRef))!.value;
      expect(catalog.kind).toBe("dict");
      if (catalog.kind !== "dict") throw new Error("Expected catalog");
      expect(dictGet(catalog, "AcroForm")).toBeUndefined();
      let count = 0; for await (const page of output.pages()) { void page; count++; }
      expect(count).toBe(1);
    } finally { await copy.close(); }
  } finally { await document.close(); await file.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
  await fs.destroy();
});
