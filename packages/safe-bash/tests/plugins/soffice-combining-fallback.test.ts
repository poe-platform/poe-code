import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStoredZipArchive, sofficeCommands } from "../../src/commands/soffice/index.js";

test("bundled soffice falls back for missing Calibri combining glyphs", async () => {
  const text = "Cafê q̂ End";
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
  });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(sofficeCommands());
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await shell.exec("soffice --headless --convert-to pdf /input.docx");
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.extractText().trim().normalize("NFC"), text.normalize("NFC"));
    assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()).every(g => g.outline?.segments.length));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
