import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosName, dictGet, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

test("bundled diffpdf returns status 2 for unreadable and unextractable inputs", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  page.drawText("same", { x: 10, y: 50, size: 10 });
  const valid = doc.save();
  const content = page.cosDoc.resolve(dictGet(page.dict, "Contents"));
  assert.ok(content?.kind === "stream");
  dictSet(content.dict, "Filter", cosName("Unsupported"));
  const invalid = doc.save();
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(diffpdfCommands());
  try {
    await writeFuseFile(fs, "/valid.pdf", valid);
    await writeFuseFile(fs, "/invalid.pdf", invalid);
    for (const [command, diagnostic] of [
      ["diffpdf /missing.pdf /valid.pdf", "diffpdf: /missing.pdf: ENOENT:"],
      ["pdfdiff /valid.pdf /invalid.pdf", "diffpdf: /invalid.pdf: Unsupported streaming PDF filter: Unsupported\n"],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.startsWith(diagnostic), result.stderr);
    }
    const equal = await shell.exec("diffpdf /valid.pdf /valid.pdf");
    assert.deepEqual({ exitCode: equal.exitCode, stdout: equal.stdout, stderr: equal.stderr }, { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/valid.pdf"), valid);
    assert.deepEqual(await readFuseFile(fs, "/invalid.pdf"), invalid);
  } finally { await shell.dispose(); await fs.destroy(); }
});
