import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

test("bundled diffpdf pairs selected pages and excludes margins without changing its inputs", async () => {
  const make = (header: string, texts: string[]) => {
    const doc = PdfDocument.create();
    for (const text of texts) {
      const page = doc.addPage([200, 200]);
      page.drawText(header, { x: 40, y: 185, size: 8 });
      page.drawText(text, { x: 40, y: 90, size: 10 });
    }
    return doc.save();
  };
  const a = make("OLD", ["one", "two"]), b = make("NEW", ["one", "inserted", "two"]);
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(diffpdfCommands());
  try {
    await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b);
    const equal = await shell.exec("diffpdf --pages1 1-2 --pages2 1,3 --margins 30,0,0,0 /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: equal.exitCode, stdout: equal.stdout, stderr: equal.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    const different = await shell.exec("pdfdiff --pages1 2 --pages2 2 --margins 30,0,0,0 /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: different.exitCode, stdout: different.stdout, stderr: different.stderr },
      { exitCode: 1, stdout: "Page 2 differs (text)\n", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/a.pdf"), a);
    assert.deepEqual(await readFuseFile(fs, "/b.pdf"), b);
  } finally { await shell.dispose(); await fs.destroy(); }
});
