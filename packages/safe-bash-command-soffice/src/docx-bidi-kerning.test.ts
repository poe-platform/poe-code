import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata, docxDocumentPrefix} from "./docx-parts.js";
import reference from "./fixtures/docx-bidi-kerning/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Actual LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No runtime oracle.
for (const [name, expected] of Object.entries(reference)) test(`authored shaped kerning: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-bidi-kerning/${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  if (typeof expected === "number") {
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const start = glyphs.findIndex(g => g.unicode === "A");
    assert.ok(Math.abs(glyphs[start + 17]!.matrix[4] - glyphs[start]!.matrix[4] - expected) < 0.2);
  } else {
    assert.equal(pdf.pageCount, expected.length);
    for (const [index, page] of expected.entries()) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      // Compare the Latin sequences; WASM has a known lam-alef extraction defect.
      const latin = glyphs.filter(g => g.unicode.codePointAt(0)! < 128);
      const recorded = page.filter(g => g.char.codePointAt(0)! < 128);
      assert.equal(latin.map(g => g.unicode).join(""), recorded.map(g => g.char).join(""));
      for (let i = 0; i < latin.length; i++) {
        assert.ok(Math.abs((latin[i]!.matrix[4] - latin[0]!.matrix[4]) - (recorded[i]!.x - recorded[0]!.x)) < 0.3, `${i}: ${latin[i]!.unicode} position`);
        assert.ok(Math.abs(latin[i]!.baselineY - (792 - recorded[i]!.y)) < 0.15, `${i}: baseline`);
      }
    }
  }
});

for (const route of ["command", "file", "async"] as const)
for (const kern of [0, 1]) test(`shaped kerning ${kern} through ${route}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-bidi-kerning/bidi-kerning-next-rtl-${kern}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, diagnostic);
  const glyphs = PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "AVATAR To WA After");
  assert.ok(Math.abs(glyphs[17]!.matrix[4] - glyphs[0]!.matrix[4] - (kern ? 105.756 : 112.536)) < 0.2);
  assert.deepEqual(input, original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  await fs.destroy();
});

for (const route of ["file", "sync"] as const) test(`inherited kerning and direct reset decide wrapping (${route})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const paragraph = (direct: string) => `<w:p><w:pPr><w:bidi/><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${direct}</w:rPr><w:t>AVATAR To WA After</w:t></w:r></w:p>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({...docxMetadata,
    "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>',
    "word/document.xml": docxDocumentPrefix + paragraph("") + paragraph('<w:kern w:val="0"/>') + paragraph('<w:kern w:val="1"/>') + '<w:sectPr><w:pgSz w:w="5860" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>'
  }).map(([name, value]) => [name, encode(value)])));
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const glyphs = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), ["AVATAR To WA After", "AVATAR To WA", "After", "AVATAR To WA After"]);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  await fs.destroy();
});
