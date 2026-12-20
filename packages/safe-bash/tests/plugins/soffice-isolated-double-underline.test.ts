import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice aligns isolated double underlines with their text", async () => {
  const body = [["xxxx ", "none"], ["iiii", "double"]]
    .map(([text, underline]) => `<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/><w:u w:val="${underline}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.docx");
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "xxxx iiii");
    assert.equal(page.paths.length, 2);
    for (const path of page.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - page.glyphs[5]!.matrix[4]) < 1e-6);
      assert.ok(Math.abs(end.x - start.x - 28.8) < 1e-6);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, page.glyphs[5]!.baselineY]);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
