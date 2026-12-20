import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource, PdfMemoryBudget, PdfRetainedDocument, dictGet, parseCosRangeObject, parseCosRangeValue } from "@poe-code/pdf-ast";

for (const count of [32, 256]) test(`published PDF recovery retires ${count} discarded scalar dictionaries`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/recovery-memory-${count}.pdf`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget });
  const retain = source.retainMemory.bind(source), release = source.releaseMemory.bind(source);
  let live = 0;
  t.mock.method(source, "retainMemory", (bytes: number) => { retain(bytes); live += bytes; });
  t.mock.method(source, "releaseMemory", (bytes: number) => { release(bytes); live -= bytes; });
  let document: PdfRetainedDocument | undefined;
  try {
    const held = await parseCosRangeObject(source, 15), heldBytes = live;
    const trailer = await parseCosRangeValue(source, new TextDecoder("latin1").decode(input).lastIndexOf("trailer") + 7);
    const trailerBytes = live - heldBytes, before = live;
    document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch", memoryBudget }, { recovery: "repair", xref: { xrefMode: "qpdf" } });
    // At the first pages boundary, only the selected trailer is newly owned.
    // The independently parsed caller values above must remain charged too.
    assert.equal(live, before + trailerBytes);
    assert.ok(trailer.value?.kind === "dict");
    for (const entry of trailer.value.entries) assert.deepEqual(dictGet(document.crossReference.trailer, entry.key.decoded), entry.value);
    assert.equal(document.crossReference.revisionCount, 0);
    assert.equal(held.value.kind, "dict");
    let pages = 0;
    for await (const page of document.pages()) {
      pages++;
      assert.deepEqual((await page.attributes()).mediaBox, [0, 0, 200, 160]);
    }
    assert.equal(pages, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  } finally {
    await document?.close(); await source.close();
    assert.equal(memoryBudget.liveBytes, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    await fs.destroy();
  }
});
