import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM 2.7.2: default Calibri 11, 13.45pt lines,
// 709.3pt first baseline. Explicit page margins keep the boundary fixture fixed.
for (const mode of ["sync", "async", "command"] as const)
for (const [separator, spacing] of [["<w:br/>", 13.45], ['<w:br w:type="textWrapping"/>', 13.45], ["<w:cr/>", 13.45], ["<w:br/><w:br/>", 26.9], ["<w:t> </w:t>", 0], ["</w:r></w:p><w:p><w:r>", 13.45]] as const)
for (const bottom of [false, true]) it(`preserves DOCX line positions (${mode}, ${separator}, bottom=${bottom})`, async () => {
  const prefix = bottom ? '<w:p><w:pPr><w:spacing w:after="103"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(35) : "";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${prefix}<w:p><w:pPr><w:widowControl w:val="0"/></w:pPr><w:r><w:t>FIRST LINE</w:t>${separator}<w:t>SECOND LINE</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  const secondPage = bottom && spacing > 0;
  assert.equal(pdf.pageCount, secondPage ? 2 : 1);
  const first = pdf.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "F" && Math.abs(glyph.baselineY - (bottom ? 58.3 : 709.3)) < 0.002);
  const second = pdf.getPage(secondPage ? 1 : 0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "S").at(-1);
  assert.ok(first); assert.ok(second);
  assert.ok(Math.abs(second.baselineY - (secondPage ? 709.3 - (spacing === 26.9 ? 13.45 : 0) : first.baselineY - spacing)) < 0.002);
  assert.equal(first.matrix[4], 54.1);
  if (spacing) assert.equal(second.matrix[4], 54.1);
  else assert.ok(second.matrix[4] > first.matrix[4]);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
});

for (const mode of ["sync", "async", "command"] as const)
for (const [separator, lines] of [["<w:br/>", 1], ['<w:br w:type="textWrapping"/>', 1], ["<w:cr/>", 1], ["<w:br/><w:br/>", 2], ["", 0]] as const)
for (const bottom of [false, true]) it(`preserves leading DOCX breaks (${mode}, ${separator}, bottom=${bottom})`, async () => {
  const prefix = '<w:p><w:pPr><w:spacing w:after="103"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(bottom ? 35 : 0);
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${prefix}<w:p><w:pPr><w:widowControl w:val="0"/></w:pPr>
    <w:r>
      ${separator}<w:t>FIRST LINE</w:t>
    </w:r>
  </w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, bottom && lines > 0 ? 2 : 1);
  const glyph = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "L");
  assert.ok(glyph);
  assert.ok(Math.abs(glyph.baselineY - (bottom ? (lines ? 709.3 - (lines - 1) * 13.45 : 58.3) : 709.3 - lines * 13.45)) < 0.002);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
});

for (const mode of ["sync", "async", "command"] as const)
for (const [separator, lines] of [["<w:br/>", 1], ['<w:br w:type="textWrapping"/>', 1], ["<w:cr/>", 1], ["<w:br/><w:br/>", 2], ["", 0]] as const)
for (const bottom of [false, true]) it(`preserves trailing DOCX breaks (${mode}, ${separator}, bottom=${bottom})`, async () => {
  const prefix = '<w:p><w:pPr><w:spacing w:after="103"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(bottom ? 35 : 0);
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${prefix}<w:p><w:pPr><w:widowControl w:val="0"/></w:pPr>
    <w:r>
      <w:t>FIRST LINE</w:t>${separator}
    </w:r>
  </w:p><w:p><w:r><w:t>SECOND LINE</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1440" w:bottom="1080"/></w:sectPr></w:body></w:document>`)});
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, bottom ? 2 : 1);
  const glyph = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "S").at(-1);
  assert.ok(glyph);
  assert.ok(Math.abs(glyph.baselineY - (bottom ? (lines ? 695.85 - (lines - 1) * 13.45 : 709.3) : 695.85 - lines * 13.45)) < 0.002);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
});
