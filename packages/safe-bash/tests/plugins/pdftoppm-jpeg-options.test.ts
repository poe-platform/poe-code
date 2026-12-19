import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";

test("published JPEG commands preserve Poppler's invalid-option policies", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftoppmCommands());
  try {
    const document = PdfDocument.create();
    document.addPage([2, 2]);
    const input = document.save(), existing = new TextEncoder().encode("KEEP");
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/out.jpg", existing);
    const rejected = await shell.exec("pdftocairo -q -jpeg -singlefile -jpegopt bogus=1 /in.pdf /out");
    assert.equal(rejected.exitCode, 99);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, 'Unknown jpeg option "bogus"\n');
    assert.deepEqual(await readFuseFile(fs, "/out.jpg"), existing);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
    const warned = await shell.exec("pdftoppm -q -jpeg -singlefile -jpegopt bogus=1 /in.pdf /out");
    assert.equal(warned.exitCode, 0);
    assert.equal(warned.stdout, "");
    assert.equal(warned.stderr, rejected.stderr);
    assert.deepEqual((await readFuseFile(fs, "/out.jpg")).slice(0, 2), Uint8Array.of(255, 216));
    const valid = await shell.exec("pdftocairo -jpeg -singlefile -jpegopt quality=90,progressive=y,optimize=y /in.pdf /out");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, "");
    assert.equal(valid.stderr, "");
    assert.deepEqual((await readFuseFile(fs, "/out.jpg")).slice(0, 2), Uint8Array.of(255, 216));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    await assert.rejects(readFuseDirectory(fs, "/scratch"), { code: "ENOENT" });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
