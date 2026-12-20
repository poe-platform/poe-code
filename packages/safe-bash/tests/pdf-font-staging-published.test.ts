import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource, PdfMemoryBudget, PdfRetainedDocument } from "@poe-code/pdf-ast";

test("published PDF fonts fit a 64 MiB working allowance with recorded Arabic word bounds", async () => {
  const fixtures = new URL("../../pdf-ast/src/fixtures/", import.meta.url);
  const input = readFileSync(new URL("pdfjs-ArabicCIDTrueType.pdf", fixtures));
  const expected = readFileSync(new URL("vertical-blocks/arabic.xhtml", fixtures), "utf8")
    .split("\n").map(line => line.trim()).filter(line => line.startsWith("<word "));
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  const storage = { fs, directory: "/scratch", memoryBudget };
  const source = await PdfFileSource.open(fs, "/input.pdf", { memoryBudget });
  let document: PdfRetainedDocument | undefined;
  try {
    document = await PdfRetainedDocument.open(source, storage);
    const words: string[] = [];
    for await (const page of document.pages()) {
      const pageMemory = new PdfMemoryBudget(undefined, memoryBudget);
      try {
        const index = await page.indexText(storage, { splitReversedGlyphs: true, onAllocation: bytes => pageMemory.reserve(bytes) });
        try {
          for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
            let text = "";
            for await (const part of word.text()) text += part;
            const [x0, y0, x1, y1] = word.bbox;
            words.push(`<word xMin="${x0.toFixed(6)}" yMin="${(842 - y1).toFixed(6)}" xMax="${x1.toFixed(6)}" yMax="${(842 - y0).toFixed(6)}">${text}</word>`);
          }
        } finally { await index.close(); }
      } finally { pageMemory.close(); }
    }
    assert.deepEqual(words, expected);
    assert.ok(input.equals(await readFuseFile(fs, "/input.pdf")));
  } finally {
    await document?.close(); await source.close();
    assert.equal(memoryBudget.liveBytes, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    await fs.destroy();
  }
});
