import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

for (const [separator, lines] of [["<w:br/>", 1], ["<w:br/><w:br/>", 2], ["<w:cr/>", 1], [`</w:r></w:p><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr>`, 1]] as const)
for (const trailing of [false, true]) it(`lays out cell breaks (${separator}, trailing=${trailing})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>A</w:t>${separator}${trailing ? "" : "<w:t>B</w:t>"}</w:r></w:p></w:tc><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>C</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>D</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/doc.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), trailing ? "ACD" : "ABCD");
    const a = glyphs.find(g => g.unicode === "A")!, b = glyphs.find(g => g.unicode === "B"), c = glyphs.find(g => g.unicode === "C")!, d = glyphs.find(g => g.unicode === "D")!;
    if (b) { assert.equal(a.baselineY - b.baselineY, 11.5 * lines); assert.equal(a.matrix[4], b.matrix[4]); }
    assert.equal(c.baselineY, a.baselineY);
    // A new empty paragraph uses the default 11pt Carlito mark; a trailing break
    // retains the preceding 10pt run's metrics.
    const rowHeight = trailing && separator.startsWith("</w:r>") ? 11.5 + 13.45 : 11.5 * (lines + 1);
    assert.ok(Math.abs(a.baselineY - d.baselineY - rowHeight) < 0.001);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  } finally { await fs.destroy(); }
});

it("wraps words between explicit breaks without losing other cells", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>Alpha Beta</w:t><w:br/><w:t>Gamma</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t>Other</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/doc.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBetaGammaOther");
    const a = glyphs[0]!, b = glyphs[5]!, g = glyphs[9]!, o = glyphs[14]!;
    assert.equal(a.baselineY - b.baselineY, 11.5);
    assert.equal(a.baselineY - g.baselineY, 23);
    assert.equal(a.matrix[4], b.matrix[4]);
    assert.equal(a.matrix[4], g.matrix[4]);
    assert.equal(o.baselineY, a.baselineY);
  } finally { await fs.destroy(); }
});
