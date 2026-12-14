import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "async", "command"] as const)
for (const [separator, spacing] of [["<w:br/>", 12.65], ['<w:br w:type="textWrapping"/>', 12.65], ["<w:cr/>", 12.65], ["<w:br/><w:br/>", 25.3], ["<w:t> </w:t>", 0], ["</w:r></w:p><w:p><w:r>", 17.65]] as const)
for (const bottom of [false, true]) it(`preserves DOCX line positions (${mode}, ${separator}, bottom=${bottom})`, async () => {
  const prefix = bottom ? '<w:p><w:pPr><w:spacing w:after="103"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(37) : "";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${prefix}<w:p><w:pPr><w:widowControl w:val="0"/></w:pPr><w:r><w:t>FIRST LINE</w:t>${separator}<w:t>SECOND LINE</w:t></w:r></w:p></w:body></w:document>`)});
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  const secondPage = bottom && spacing > 0;
  assert.equal(pdf.pageCount, secondPage ? 2 : 1);
  const first = pdf.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "F" && Math.abs(glyph.baselineY - (bottom ? 61.4 : 720)) < 0.002);
  const second = pdf.getPage(secondPage ? 1 : 0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "S").at(-1);
  assert.ok(first); assert.ok(second);
  assert.ok(Math.abs(second.baselineY - (secondPage ? 720 - (spacing === 25.3 ? 12.65 : 0) : first.baselineY - spacing)) < 0.002);
  assert.equal(first.matrix[4], 54.1);
  if (spacing) assert.equal(second.matrix[4], 54.1);
  else assert.ok(second.matrix[4] > first.matrix[4]);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
});

for (const mode of ["sync", "async", "command"] as const)
for (const [separator, lines] of [["<w:br/>", 1], ['<w:br w:type="textWrapping"/>', 1], ["<w:cr/>", 1], ["<w:br/><w:br/>", 2], ["", 0]] as const)
for (const bottom of [false, true]) it(`preserves leading DOCX breaks (${mode}, ${separator}, bottom=${bottom})`, async () => {
  const prefix = '<w:p><w:pPr><w:spacing w:after="103"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(bottom ? 37 : 0);
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${prefix}<w:p><w:pPr><w:widowControl w:val="0"/></w:pPr>
    <w:r>
      ${separator}<w:t>FIRST LINE</w:t>
    </w:r>
  </w:p></w:body></w:document>`)});
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, bottom && lines > 0 ? 2 : 1);
  const glyph = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "L");
  assert.ok(glyph);
  assert.ok(Math.abs(glyph.baselineY - (bottom ? (lines ? 720 - (lines - 1) * 12.65 : 61.4) : 720 - lines * 12.65)) < 0.002);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
});

for (const mode of ["sync", "async", "command"] as const)
for (const [separator, lines] of [["<w:br/>", 1], ['<w:br w:type="textWrapping"/>', 1], ["<w:cr/>", 1], ["<w:br/><w:br/>", 2], ["", 0]] as const)
for (const bottom of [false, true]) it(`preserves trailing DOCX breaks (${mode}, ${separator}, bottom=${bottom})`, async () => {
  const prefix = '<w:p><w:pPr><w:spacing w:after="103"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>'.repeat(bottom ? 37 : 0);
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${prefix}<w:p><w:pPr><w:widowControl w:val="0"/></w:pPr>
    <w:r>
      <w:t>FIRST LINE</w:t>${separator}
    </w:r>
  </w:p><w:p><w:r><w:t>SECOND LINE</w:t></w:r></w:p></w:body></w:document>`)});
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", "pdf", "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, bottom ? 2 : 1);
  const glyph = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode === "S").at(-1);
  assert.ok(glyph);
  assert.ok(Math.abs(glyph.baselineY - (bottom ? (lines ? 702.35 - (lines - 1) * 12.65 : 720) : 702.35 - lines * 12.65)) < 0.002);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "command" ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
});
