import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { wkhtmltopdfCommands } from "../../src/commands/wkhtmltopdf/index.js";

const encoder = new TextEncoder();

test("bundled furniture keeps requested typography and rejects unavailable fonts atomically", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  await writeFuseFile(fs, "/input.html", encoder.encode("<title>Title</title><h1>Section</h1><p>Body</p>"));
  try {
    const result = await shell.exec('wkhtmltopdf --header-right "[section]" --header-font-name Courier --header-font-size 24 /input.html /output.pdf');
    assert.equal(result.exitCode, 0, result.stderr);
    const original = await readFuseFile(fs, "/output.pdf");
    const glyphs = PdfDocument.load(original).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.filter(g => g.fontSize === 24 && g.fontName === "Courier").map(g => g.unicode).join(""), "Section");

    const rejected = await shell.exec('wkhtmltopdf --header-left Text --header-font-name "Unavailable Face" /input.html /output.pdf');
    assert.equal(rejected.exitCode, 1);
    assert.ok(rejected.stderr.includes("UNSUPPORTED_CAPABILITY"), rejected.stderr);
    assert.deepEqual(await readFuseFile(fs, "/output.pdf"), original);
  } finally { await shell.dispose(); }
});
