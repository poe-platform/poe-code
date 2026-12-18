import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

test("bundled PDF comparisons honor shell working memory and recover after rejection", async () => {
  const document = PdfDocument.create();
  document.addPage([100, 100]).drawText("same", { x: 10, y: 50, size: 10 });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(diffpdfCommands());
  try {
    await writeFuseFile(fs, "/a.pdf", document.save());
    await assert.rejects(shell.exec("diffpdf /a.pdf /a.pdf", { limits: { maxMemoryBytes: 64 * 1024 } }), /memory|maxMemoryBytes/i);
    const result = await shell.exec("pdfdiff /a.pdf /a.pdf", { limits: { maxMemoryBytes: 16 * 1024 * 1024 } });
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout: "", stderr: "" });
  } finally { await shell.dispose(); await fs.destroy(); }
});
