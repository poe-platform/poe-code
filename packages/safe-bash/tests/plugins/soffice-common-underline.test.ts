import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice rounds colored underline ranges beside plain text", async () => {
  const body = [["plain ", "none", "000000"], ["iiii ", "single", "000000"], ["nnnnn", "single", "CC0000"]]
    .map(([text, underline, color]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:u w:val="${underline}"/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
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
    assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "plain iiii nnnnn");
    assert.deepEqual(page.paths.map(path => {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      return [start.x, end.x].map(value => Math.round(value * 1e6) / 1e6);
    }), [[100.7, 114.7], [114.7, 148]]);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
