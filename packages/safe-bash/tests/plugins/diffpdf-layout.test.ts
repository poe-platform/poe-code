import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

test("bundled diffpdf detects interior glyph movement and ignores coordinate noise", async () => {
  const make = (middle: number) => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    for (const [text, x] of [["A", 20], ["B", middle], ["C", 32]] as const) {
      page.drawText(text, { x, y: 100, size: 10, font: "Courier" });
    }
    return doc.save();
  };
  const a = make(26), b = make(26.5), noise = make(26.0004);
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(diffpdfCommands());
  try {
    await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b); await writeFuseFile(fs, "/noise.pdf", noise);
    const changed = await shell.exec("diffpdf --layout /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: changed.exitCode, stdout: changed.stdout, stderr: changed.stderr },
      { exitCode: 1, stdout: "Page 1 differs (layout)\n", stderr: "" });
    const equal = await shell.exec("pdfdiff --layout /a.pdf /noise.pdf");
    assert.deepEqual({ exitCode: equal.exitCode, stdout: equal.stdout, stderr: equal.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/a.pdf"), a);
    assert.deepEqual(await readFuseFile(fs, "/b.pdf"), b);
    assert.deepEqual(await readFuseFile(fs, "/noise.pdf"), noise);
  } finally { await shell.dispose(); await fs.destroy(); }
});
