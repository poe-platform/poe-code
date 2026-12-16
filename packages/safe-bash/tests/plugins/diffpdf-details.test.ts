import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

test("bundled diffpdf reviews text edits with unchanged inputs and summary status", async () => {
  const make = (text: string) => {
    const doc = PdfDocument.create();
    doc.addPage([200, 200]).drawText(text, { x: 20, y: 90, size: 10 });
    return doc.save();
  };
  const a = make("one old end"), b = make("one new end");
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(diffpdfCommands());
  try {
    await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b);
    const changed = await shell.exec("diffpdf --words --details /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: changed.exitCode, stdout: changed.stdout, stderr: changed.stderr },
      { exitCode: 1, stdout: 'Page 1 differs (words)\n- words 2: ["old"]\n+ words 2: ["new"]\n', stderr: "" });
    const equal = await shell.exec("pdfdiff --characters --details /a.pdf /a.pdf");
    assert.deepEqual({ exitCode: equal.exitCode, stdout: equal.stdout, stderr: equal.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    const summary = await shell.exec("diffpdf /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: summary.exitCode, stdout: summary.stdout, stderr: summary.stderr },
      { exitCode: 1, stdout: "Page 1 differs (text)\n", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/a.pdf"), a);
    assert.deepEqual(await readFuseFile(fs, "/b.pdf"), b);
  } finally { await shell.dispose(); await fs.destroy(); }
});
