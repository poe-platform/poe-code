import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftotextCommands } from "../../src/commands/pdftotext/index.js";

test("published pdftotext preserves each link beside its text", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftotextCommands());
  try {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]), uri = "https://example.test/";
    page.drawText("FIRST", { x: 10, y: 100, size: 10, font: "Courier" });
    page.drawText("SECOND", { x: 10, y: 85, size: 10, font: "Courier" });
    page.drawText(uri, { x: 10, y: 70, size: 10, font: "Courier" });
    page.addLinkAnnotation({ rect: [9, 98, 41, 109], uri });
    page.addLinkAnnotation({ rect: [9, 83, 47, 94], uri });
    const input = doc.save();
    await writeFuseFile(fs, "/input.pdf", input); await mkdirFusePath(fs, "/scratch");
    const result = await shell.exec("pdftotext -raw -urls /input.pdf -");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    assert.equal(result.stdout, `FIRST [${uri}]\nSECOND [${uri}]\n${uri}\f`);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await shell.dispose(); await fs.destroy(); }
});
