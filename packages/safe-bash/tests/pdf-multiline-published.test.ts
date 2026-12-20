import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { pdftkCommands } from "../src/commands/pdftk/index.js";

test("published pdftk retains fitting multiline descenders through Shell fill and flatten", async () => {
  const input = PdfDocument.create(), page = input.addPage([200, 120]);
  const field = input.cos.allocateObject(cosDict({
    FT: cosName("Tx"), Subtype: cosName("Widget"), T: cosString("text"),
    Ff: cosNumber(4096), DA: cosString("/Helvetica 12 Tf"),
    Rect: cosArray([20, 20, 170, 90].map(value => cosNumber(value))),
  }));
  dictSet(page.pageDict, "Annots", cosArray([field]));
  dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  const lines = ["First line", "Second line", "Third line", "Fourth line", "gypqj END"];
  const value = lines.join("\r\n");
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(pdftkCommands());
  try {
    await writeFuseFile(fs, "/input.pdf", input.save());
    await writeFuseFile(fs, "/data.fdf", new TextEncoder().encode(`%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (text) /V (${lines.join("\\r\\n")}) >>] >> >> endobj`));
    for (const command of [
      "pdftk /input.pdf fill_form /data.fdf output /filled.pdf",
      "pdftk /filled.pdf output /flat.pdf flatten",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.equal(PdfDocument.load(await readFuseFile(fs, "/filled.pdf")).getFormFields()[0]!.value, value);
    const flattened = PdfDocument.load(await readFuseFile(fs, "/flat.pdf"));
    const glyphs = flattened.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), lines.join(""));
    let offset = 0;
    for (const [row, line] of lines.entries()) {
      for (const glyph of glyphs.slice(offset, offset + line.length)) assert.ok(Math.abs(glyph.baselineY - (79.828 - row * 13.872)) < 0.001);
      offset += line.length;
    }
    assert.equal(flattened.getFormFields().length, 0);
  } finally {
    await shell.dispose(); await fs.destroy();
  }
});
