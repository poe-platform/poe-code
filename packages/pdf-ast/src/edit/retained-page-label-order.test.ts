import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, copyRetainedPagesChunks, editRetainedDocument, saveRetainedDocumentChunks, type RetainedPageLabel } from "../index.js";

// Exercise backing cleanup with a compact fixture instead of changing runtime defaults.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const storage = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...storage, PagedStorage: class extends storage.PagedStorage {
    constructor(...args: ConstructorParameters<typeof storage.PagedStorage>) { super(args[0], args[1] ?? 1, args[2]); }
  } };
});

it.each(["sync", "async"].flatMap(mode => [0, 3].flatMap(index => [false, true].map(spill => ({ mode, index, spill })))))("rejects unordered $mode page-label rules ending at $index (spill=$spill) without closing the source", async ({ mode, index, spill }) => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
  await mkdirFusePath(fs, "/scratch");
  const original = PdfDocument.create();
  for (let index = 0; index < 6; index++) original.addPage();
  const bytes = original.save();
  await writeFuseFile(fs, "/input", bytes);
  const storage = { fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  const before = new Set(live), files = await readFuseDirectory(fs, "/scratch");
  let returned = false, acquired = false, edited: Awaited<ReturnType<typeof editRetainedDocument>> | undefined;
  function* rules() {
    try {
      yield { index: 3, style: "D", prefix: spill ? "Part-".repeat(4096) : "Part-", start: 1 };
      acquired = live.size > before.size;
      yield { index, style: "r" };
      throw new Error("Read past invalid page label");
    } finally { returned = true; }
  }
  try {
    const pageLabels = mode === "sync" ? rules() : (async function* () { yield* rules(); })();
    const editing = editRetainedDocument(document, storage, { pageLabels }).then(result => { edited = result; return result; });
    await expect(editing).rejects.toThrow(new RangeError("PDF page label indices must be strictly increasing"));
    expect(returned).toBe(true);
    if (spill) expect(acquired).toBe(true);
    expect(live).toEqual(before);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual(files);
    expect(await source.read(0, bytes.length)).toEqual(bytes);
    let count = 0;
    for await (const page of document.pages()) { expect(page.index).toBe(count++); }
    expect(count).toBe(6);
    const labels = [];
    for await (const label of document.pageLabels()) labels.push(label);
    expect(labels).toEqual([]);
  } finally { await edited?.close(); await document.close(); await source.close(); }
  expect(live.size).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([
  [{ index: 0, style: "r" }, { index: 3, style: "D", prefix: "Part-", start: 1 }],
  [{ index: 0, style: "A", start: 26 }, { index: 3, style: "a", start: 27 }],
  [{ index: 0, style: "R", start: 4 }, { index: 3, prefix: "Appendix" }],
  [{ index: 0, style: "D", prefix: "日本語-", start: 7 }],
].map(pageLabels => ({ pageLabels })))("round-trips ordered label styles and prefixes: $pageLabels", async ({ pageLabels }) => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const original = PdfDocument.create(); for (let index = 0; index < 6; index++) original.addPage();
  await writeFuseFile(fs, "/input", original.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  const edited = await editRetainedDocument(document, storage, { pageLabels });
  try {
    const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
    await writeFuseFile(fs, "/output", Buffer.concat(chunks));
    const savedSource = await PdfFileSource.open(fs, "/output"), saved = await PdfRetainedDocument.open(savedSource, storage);
    try {
      const labels = []; for await (const label of saved.pageLabels()) labels.push(label);
      expect(labels).toEqual(pageLabels.map(label => ({ start: 1, ...label })));
    } finally { await saved.close(); await savedSource.close(); }
  } finally { await edited.close(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

// MuPDF 1.28.6's recorded ordered control labels are i, ii, iii, Part-1, Part-2, Part-3.
it.each([
  { indices: [1, 2, 4, 5], expected: [{ index: 0, style: "r", start: 2 }, { index: 2, style: "D", prefix: "Part-", start: 2 }] },
  { indices: [4, 4, 1], expected: [{ index: 0, style: "D", prefix: "Part-", start: 2 }, { index: 1, style: "D", prefix: "Part-", start: 2 }, { index: 2, style: "r", start: 2 }] },
  { indices: [5, 4, 3, 2, 1, 0], expected: [{ index: 0, style: "D", prefix: "Part-", start: 3 }, { index: 1, style: "D", prefix: "Part-", start: 2 }, { index: 2, style: "D", prefix: "Part-", start: 1 }, { index: 3, style: "r", start: 3 }, { index: 4, style: "r", start: 2 }, { index: 5, style: "r", start: 1 }] },
])("preserves effective labels when copying $indices", async ({ indices, expected }) => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const original = PdfDocument.create(); for (let index = 0; index < 6; index++) original.addPage();
  await writeFuseFile(fs, "/input", original.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  const pageLabels: RetainedPageLabel[] = [{ index: 0, style: "r" }, { index: 3, style: "D", prefix: "Part-" }];
  const edited = await editRetainedDocument(document, storage, { pageLabels });
  try {
    const sources = (async function* () { yield { document: edited.document, indices }; })();
    const chunks = []; for await (const chunk of copyRetainedPagesChunks(sources, storage, { selectPageLabels: true })) chunks.push(chunk);
    await writeFuseFile(fs, "/output", Buffer.concat(chunks));
    const savedSource = await PdfFileSource.open(fs, "/output"), saved = await PdfRetainedDocument.open(savedSource, storage);
    try {
      const labels = []; for await (const label of saved.pageLabels()) labels.push(label);
      expect(labels).toEqual(expected);
    } finally { await saved.close(); await savedSource.close(); }
  } finally { await edited.close(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
