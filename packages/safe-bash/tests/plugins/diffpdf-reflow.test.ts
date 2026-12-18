import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

test("bundled diffpdf ignores text reflow and reports changed words through pdfdiff", async () => {
  const make = (...lines: string[]) => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    lines.forEach((text, index) => page.drawText(text, { x: 20, y: 90 - index * 20, size: 10 }));
    return doc.save();
  };
  const original = make("one two"), reflowed = make("one", "two"), changed = make("one", "new");
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(diffpdfCommands());
  try {
    await writeFuseFile(fs, "/a.pdf", original);
    await writeFuseFile(fs, "/b.pdf", reflowed);
    await writeFuseFile(fs, "/c.pdf", changed);
    const equal = await shell.exec("diffpdf --details /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: equal.exitCode, stdout: equal.stdout, stderr: equal.stderr },
      { exitCode: 0, stdout: "", stderr: "" });
    const different = await shell.exec("pdfdiff --text --details /a.pdf /c.pdf");
    assert.deepEqual({ exitCode: different.exitCode, stdout: different.stdout, stderr: different.stderr },
      { exitCode: 1, stdout: 'Page 1 differs (text)\n- words 2: ["two"]\n+ words 2: ["new"]\n', stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/a.pdf"), original);
    assert.deepEqual(await readFuseFile(fs, "/b.pdf"), reflowed);
    assert.deepEqual(await readFuseFile(fs, "/c.pdf"), changed);
  } finally { await shell.dispose(); await fs.destroy(); }
});
