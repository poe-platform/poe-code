import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { dictGet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { createRetainedPageCopy } from "./retained-page-copy.js";

it.each([4, 8])("indexes %i source pages once across reversed and duplicate batches", async count => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const input = PdfDocument.create();
  for (let index = 0; index < count; index++) input.addPage({ width: 100 + index, height: 200 });
  await writeFuseFile(fs, "/input", input.save());
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), storage = { fs, directory: "/scratch", memoryBudget };
  const file = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(file, storage);
  const catalog = (await document.lookup(document.crossReference.rootRef))!.value;
  const parent = catalog.kind === "dict" ? dictGet(catalog, "Pages") : undefined;
  const reads = vi.spyOn(document.objects, "get");
  const pages = document.pages.bind(document); let yielded = 0;
  const walks = vi.spyOn(document, "pages").mockImplementation(async function* () {
    for await (const page of pages()) { yielded++; yield page; }
  });
  const indices = Array.from({ length: count * 2 }, (_, index) => count - 1 - index % count);
  try {
    const copy = await createRetainedPageCopy(indices.map(index => ({ document, indices: [index] })), storage);
    try {
      const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk);
      const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
      expect(output.getPages().map(page => page.getSize().width)).toEqual(indices.map(index => 100 + index));
      expect(walks).toHaveBeenCalledTimes(1);
      expect(yielded).toBe(count);
      expect(parent?.kind).toBe("ref");
      if (parent?.kind === "ref") expect(reads.mock.calls.filter(([number]) => number === parent.objectNumber)).toHaveLength(1);
    } finally { await copy.close(); }
  } finally { await document.close(); await file.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("replaces the source index when the caller closes and reopens source graphs", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const width of [100, 200]) {
    const input = PdfDocument.create(); input.addPage({ width, height: 300 }); input.addPage({ width: width + 1, height: 300 });
    await writeFuseFile(fs, `/${width}`, input.save());
  }
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), storage = { fs, directory: "/scratch", memoryBudget };
  async function* sources() {
    for (const width of [100, 200, 100]) {
      const file = await PdfFileSource.open(fs, `/${width}`), document = await PdfRetainedDocument.open(file, storage);
      const walk = vi.spyOn(document, "pages");
      try {
        yield { document, indices: [1] }; yield { document, indices: [0] };
        expect(walk).toHaveBeenCalledTimes(1);
      } finally { await document.close(); await file.close(); }
    }
  }
  const copy = await createRetainedPageCopy(sources(), storage);
  try {
    const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk);
    const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    expect(output.getPages().map(page => page.getSize().width)).toEqual([101, 100, 201, 200, 101, 100]);
  } finally { await copy.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["cancel", "invalid"])("releases a reused source index after %s", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const input = PdfDocument.create(); input.addPage(); await writeFuseFile(fs, "/input", input.save());
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), storage = { fs, directory: "/scratch", memoryBudget };
  const file = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(file, storage);
  const controller = new AbortController(), reason = new Error("cancelled copy");
  async function* sources() {
    yield { document, indices: [0] };
    if (mode === "cancel") controller.abort(reason);
    yield { document, indices: [1] };
  }
  try {
    await expect(createRetainedPageCopy(sources(), storage, { signal: controller.signal })).rejects.toThrow(mode === "cancel" ? reason : "Page index out of bounds");
  } finally { await document.close(); await file.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
