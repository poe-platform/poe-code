import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { diffpdfCommands } from "../../src/commands/diffpdf/index.js";

test("bundled diffpdf authenticates both inputs without modifying encrypted files", async () => {
  const doc = PdfDocument.create();
  doc.addPage([100, 100]).drawText("same", { x: 10, y: 50, size: 10 });
  const a = doc.save({ encrypt: { revision: 3, userPassword: "old secret" } });
  const b = doc.save({ encrypt: { revision: 3, userPassword: "new secret" } });
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffpdfCommands({ password1: "old secret" }));
  try {
    await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b);
    const equal = await shell.exec("pdfdiff --password2 'new secret' /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: equal.exitCode, stdout: equal.stdout, stderr: equal.stderr },
      { exitCode: 0, stdout: "", stderr: "" });
    const invalid = await shell.exec("diffpdf --password2 wrong /a.pdf /b.pdf");
    assert.deepEqual({ exitCode: invalid.exitCode, stdout: invalid.stdout, stderr: invalid.stderr },
      { exitCode: 2, stdout: "", stderr: "diffpdf: /b.pdf: Invalid PDF password\n" });
    assert.deepEqual(await readFuseFile(fs, "/a.pdf"), a);
    assert.deepEqual(await readFuseFile(fs, "/b.pdf"), b);
  } finally { await shell.dispose(); await fs.destroy(); }
});
