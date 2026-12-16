import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";

test("published PDF commands retain font and Cairo quality controls", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdftoppmCommands());
  try {
    const document = PdfDocument.create(), page = document.addPage([64, 32]);
    page.drawText("Hello", { x: 2.3, y: 18.2, size: 10 });
    await writeFuseFile(fs, "/text.pdf", document.save());
    const disabled = await shell.exec("pdftoppm -png -r 72 -singlefile -freetype no /text.pdf /disabled");
    assert.equal(disabled.exitCode, 0);
    assert.equal(disabled.stdout, "");
    assert.equal(disabled.stderr, "Syntax Error: Couldn't create a font for 'Helvetica'\n");
    assert.ok(decodePng(await readFuseFile(fs, "/disabled.png")).data.every(value => value === 255));
    for (const mode of ["gray", "subpixel"]) {
      const result = await shell.exec(`pdftocairo -png -r 72 -singlefile -antialias ${mode} /text.pdf /${mode}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
    assert.notDeepEqual(decodePng(await readFuseFile(fs, "/gray.png")).data,
      decodePng(await readFuseFile(fs, "/subpixel.png")).data);
  } finally { await shell.dispose(); await fs.destroy(); }
});
