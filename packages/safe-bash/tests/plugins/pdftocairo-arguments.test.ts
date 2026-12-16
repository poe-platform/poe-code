import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";

test("published pdftocairo rejects invalid PDF arguments without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(pdftoppmCommands());
  try {
    const document = PdfDocument.create();
    document.addPage([2, 2]);
    const input = document.save();
    const existing = new TextEncoder().encode("preserve output");
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/out.pdf", existing);
    for (const args of ["-unknown-flag /in.pdf /out.pdf", "/in.pdf /out.pdf /extra.pdf"]) {
      const result = await shell.exec(`pdftocairo -pdf ${args}`);
      assert.equal(result.exitCode, 99);
      assert.equal(result.stdout, "");
      assert.notEqual(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/out.pdf"), existing);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.pdf", "out.pdf"]);
    }
    const result = await shell.exec("pdftocairo -pdf /in.pdf /out.pdf");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(PdfDocument.load(await readFuseFile(fs, "/out.pdf")).pageCount, 1);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
