import assert from "node:assert/strict";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdfseparateCommands } from "../../src/commands/pdfseparate/index.js";

test("pdfseparate rejects an invalid template without overwriting a shell file", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Selected page", { x: 10, y: 20 });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdfseparateCommands());
  const original = new TextEncoder().encode("original");
  try {
    await writeFuseFile(fs, "/in.pdf", doc.save());
    await writeFuseFile(fs, "/out-1-%d.pdf", original);
    const rejected = await shell.exec("pdfseparate /in.pdf /out-%d-%d.pdf");
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [99, "", "Syntax Error: '/out-%d-%d.pdf' can only contain one '%d' pattern\n"]);
    assert.deepEqual(await readFuseFile(fs, "/out-1-%d.pdf"), original);
    const extracted = await shell.exec("pdfseparate /in.pdf /out-%03d.pdf");
    assert.deepEqual([extracted.exitCode, extracted.stdout, extracted.stderr], [0, "", ""]);
    assert.ok(PdfDocument.load(await readFuseFile(fs, "/out-001.pdf")).extractText().includes("Selected page"));
  } finally { await shell.dispose(); await fs.destroy(); }
});
