import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftotextCommands } from "../../src/commands/pdftotext/index.js";

test("pdftohtml -nomerge reaches the bundled renderer through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftotextCommands());
  try {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    page.drawText("First", { x: 10, y: 160, size: 12 });
    page.drawText("Second", { x: 10, y: 148, size: 12 });
    const input = doc.save(); await writeFuseFile(fs, "/input.pdf", input);
    const result = await shell.exec("pdftohtml -s -i -stdout /input.pdf > /merged.html && pdftohtml -s -i -stdout -nomerge /input.pdf > /separate.html");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    const merged = new TextDecoder().decode(await readFuseFile(fs, "/merged.html"));
    const separate = new TextDecoder().decode(await readFuseFile(fs, "/separate.html"));
    assert.ok(merged.includes("First<br/>Second</p>"));
    assert.ok(separate.includes("First</p>"));
    assert.ok(separate.includes("Second</p>"));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    await assert.rejects(readFuseDirectory(fs, "/scratch"), { code: "ENOENT" });
  } finally { await shell.dispose(); await fs.destroy(); }
});
