import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { qpdfCommands } from "../../src/commands/qpdf/index.js";

test("bundled qpdf rejects an invalid stream mode without overwriting the destination", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    const original = new TextEncoder().encode("KEEP");
    await writeFuseFile(fs, "/out.pdf", original);
    const result = await shell.exec("qpdf --empty --stream-data=invalid /out.pdf");
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "qpdf: invalid stream-data mode invalid\n");
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    const valid = await shell.exec("qpdf --empty --stream-data=preserve /out.pdf");
    assert.equal(valid.exitCode, 0, valid.stderr);
    const pages = await shell.exec("qpdf --show-npages /out.pdf");
    assert.equal(pages.exitCode, 0, pages.stderr);
    assert.equal(pages.stdout, "0\n");
  } finally { await shell.dispose(); }
});
