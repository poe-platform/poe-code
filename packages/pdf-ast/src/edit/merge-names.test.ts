import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosString, cosStream, dictGet, dictSet, type PdfCosString } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

function input(marker: string) {
  const document = PdfDocument.create(), page = document.addPage([40, 40]);
  const destination = document.cos.allocateObject(cosDict({ D: cosArray([page.ref, cosName("Fit")]), Marker: cosString(marker) }));
  const binary: PdfCosString = { kind: "string", bytes: new Uint8Array([255, 0]), format: "hex" };
  const leaf = document.cos.allocateObject(cosDict({ Names: cosArray([binary, destination, cosString(marker), destination, cosString("shared"), destination]) }));
  const tree = document.cos.allocateObject(cosDict({ Kids: cosArray([leaf]) }));
  // Cyclic Kids must not loop or repeat entries.
  dictSet(document.cos.resolveDict(leaf)!, "Kids", cosArray([tree]));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Names", cosDict({ Dests: tree, Custom: tree }));
  return document;
}

for (const retained of [false, true]) it(`merges byte-sorted name trees and remaps destination pages (retained=${retained})`, async () => {
  const sources = [input("B"), input("A")];
  let output = PdfDocument.create();
  if (retained) {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
    const storage = { fs, directory: "/scratch", memoryBudget };
    await mkdirFusePath(fs, "/scratch");
    async function* selections() {
      for (const [index, document] of sources.entries()) {
        await writeFuseFile(fs, `/input${index}`, document.save());
        const source = await PdfFileSource.open(fs, `/input${index}`, { memoryBudget });
        const opened = await PdfRetainedDocument.open(source, storage);
        try { yield { document: opened, indices: [0] }; }
        finally { await opened.close(); await source.close(); }
      }
    }
    const chunks = [];
    for await (const chunk of copyRetainedPagesChunks(selections(), storage, { includeNames: true })) chunks.push(chunk);
    output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
  } else {
    for (const source of sources) for (const ignored of output.copyPagesFromSteps(source, [0], { includeNames: true })) { /* drain */ }
    output = PdfDocument.load(output.save());
  }
  const names = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Names"))!;
  for (const category of ["Dests", "Custom"]) {
    const tree = output.cos.resolveDict(dictGet(names, category))!;
    const pairs = output.cos.resolveArray(dictGet(tree, "Names"))!.items;
    expect(pairs.filter((_, index) => index % 2 === 0).map(node => [...(node as PdfCosString).bytes])).toEqual([[65], [66], [...new TextEncoder().encode("shared")], [255, 0]]);
    for (const [index, page] of [1, 0, 0, 0].entries()) {
      const destination = output.cos.resolveDict(pairs[index * 2 + 1])!;
      expect(output.cos.resolveArray(dictGet(destination, "D"))!.items[0]).toMatchObject({ kind: "ref", objectNumber: output.getPage(page).ref.objectNumber });
    }
  }
});

it("enforces retained name-tree depth limits and releases scratch storage", async () => {
  const document = input("A"), names = document.cos.resolveDict(dictGet(document.cos.resolveDict(document.cos.rootRef)!, "Names"))!;
  for (let depth = 0; depth < 5; depth++) dictSet(names, "Dests", document.cos.allocateObject(cosDict({ Kids: cosArray([dictGet(names, "Dests")!]) })));
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024), storage = { fs, directory: "/scratch", memoryBudget };
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", document.save());
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget }), retained = await PdfRetainedDocument.open(source, storage);
  try {
    const copy = copyRetainedPagesChunks(retained, [0], storage, { includeNames: true, maxRecursionDepth: 3 });
    await expect(copy.next()).rejects.toThrow("PDF page copy depth limit exceeded");
    await copy.return();
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  expect(memoryBudget.liveBytes).toBe(0);
});

it("copies attachment payloads once when names and attachments are both merged", async () => {
  const document = input("A"), names = document.cos.resolveDict(dictGet(document.cos.resolveDict(document.cos.rootRef)!, "Names"))!;
  const embedded = document.cos.allocateObject(cosStream(new TextEncoder().encode("payload".repeat(10000))));
  dictSet(names, "EmbeddedFiles", cosDict({ Names: cosArray([cosString("file.txt"), cosDict({ F: cosString("file.txt"), EF: cosDict({ F: embedded }) })]) }));
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/scratch" };
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", document.save());
  const source = await PdfFileSource.open(fs, "/input"), retained = await PdfRetainedDocument.open(source, storage);
  try {
    const chunks = [];
    for await (const chunk of copyRetainedPagesChunks(retained, [0], storage, { includeNames: true, includeAttachments: true })) chunks.push(chunk);
    const bytes = new Uint8Array(Buffer.concat(chunks));
    expect(bytes.length).toBeLessThan(3000);
    const output = PdfDocument.load(bytes), catalog = output.cos.resolveDict(output.cos.rootRef)!;
    const copiedNames = output.cos.resolveDict(dictGet(catalog, "Names"))!;
    expect(copiedNames.entries.map(entry => entry.key.decoded).sort()).toEqual(["Custom", "Dests", "EmbeddedFiles"]);
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
