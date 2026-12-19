import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftotextCommands } from "../../src/commands/pdftotext/index.js";

test("published pdftohtml rejects fractional pages without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftotextCommands());
  try {
    const doc = PdfDocument.create();
    doc.addPage().drawText("Selected page", { x: 20, y: 100 });
    const input = doc.save(), previous = new TextEncoder().encode("existing output");
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/out.html", previous);
    const invalid = await shell.exec("pdftohtml -noframes -i -f 1.5 /in.pdf /out.html");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("Usage: pdftohtml"), invalid.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.html"), previous);
    const valid = await shell.exec("pdftohtml -noframes -i -f 1 -l 1 /in.pdf /out.html");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, "Page-1\n");
    assert.equal(valid.stderr, "");
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/out.html")).includes("Selected page"));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
