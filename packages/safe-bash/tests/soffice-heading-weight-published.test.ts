import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {createStoredZipArchive, evalSyncSoffice, sofficeCommands} from "../src/commands/soffice/index.js";

for (const route of ["shell", "sync"] as const) test(`bundled soffice honors regular and italic heading runs (${route})`, async () => {
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:rPr><w:b/></w:rPr></w:style></w:styles>'),
    "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Regular</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:i/></w:rPr><w:t>Italic</w:t></w:r><w:r><w:t>Bold</w:t></w:r></w:p></w:body></w:document>')
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem(), shell = new Shell({fs, cwd: "/"}).use(sofficeCommands());
  try {
    let output: Uint8Array;
    if (route === "shell") {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await shell.exec("soffice --headless --convert-to pdf /input.docx");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      output = await readFuseFile(fs, "/input.pdf");
    } else {
      const files = new Map([["/input.docx", input]]);
      assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.docx"], path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
      assert.deepEqual(files.get("/input.docx"), original);
      output = files.get("/input.pdf")!;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "RegularItalicBold");
    assert.deepEqual([...new Set(glyphs.map(glyph => glyph.fontName))], ["Carlito-Regular", "Carlito-Italic", "Carlito-Bold"]);
  } finally {await shell.dispose(); await fs.destroy();}
});
