import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-hidden-field-boundaries.json" with {type: "json"};

// Recorded actual Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Retain only document XML and glyph origins;
// all other package members equal the existing ASK fixture. No live oracle.
// Empty SwFieldPortion keeps Width(0) (porfld.cxx:354-358, explanatory source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1, not an embedded-source attestation).
const source = readFileSync(new URL("./fixtures/docx-odt-ask-field/hidden-body-simple.docx", import.meta.url));
for (const reference of references) it(`preserves hidden body field layout: ${reference.name}`, async () => {
  assert.equal(createHash("sha256").update(reference.xml).digest("hex"), reference.xmlSHA256);
  const parts = readZipArchiveEntries(source);
  parts.set("word/document.xml", new TextEncoder().encode(reference.xml));
  const input = createStoredZipArchive(Object.fromEntries(parts)), original = input.slice();
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["source.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    for (const [index, expected] of reference.pages.entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.equal(glyphs.map(g => g.unicode).join(""), expected.text);
      for (const [i, glyph] of glyphs.entries()) {
        assert.equal(glyph.fontName, "LiberationSans");
        assert.equal(glyph.fontSize, 12);
        assert.ok(Math.abs(glyph.matrix[4] - expected.x[i]!) < 0.0001,
          `page ${index + 1} glyph ${i}: x=${glyph.matrix[4]}, expected ${expected.x[i]}`);
        assert.ok(Math.abs(glyph.matrix[5] - (792 - expected.y[i]!)) < 0.0001);
      }
    }
  } finally {await fs.destroy();}
});

for (const complex of [false, true]) for (const kind of ["ASK", "SET"]) it(`keeps real style, tab and wrapping boundaries around ${kind} (${complex})`, async () => {
  const instruction = kind === "ASK" ? 'ASK Customer &quot;Prompt&quot;' : 'SET Customer &quot;Answer&quot;';
  const cache = '<w:r><w:rPr><w:i/><w:sz w:val="40"/></w:rPr><w:t>Hidden answer</w:t></w:r>';
  const field = complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
  const convert = async (marker: string) => {
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>`
      + `<w:r><w:t>Before</w:t></w:r>${marker}<w:r><w:rPr><w:b/></w:rPr><w:t>After several words that wrap onto another line</w:t></w:r>`
      + `${marker}<w:r><w:tab/><w:t>Tab</w:t><w:br/></w:r>${marker}<w:r><w:t>Next line</w:t></w:r>`
      + '</w:p><w:sectPr><w:pgSz w:w="5000" w:h="12000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr></w:body></w:document>';
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(xml)}), files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  };
  const expected = await convert(""), actual = await convert(field);
  assert.deepEqual(actual.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]), expected.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]));
  assert.ok(new Set(actual.map(g => g.matrix[5])).size >= 3, "exercise wrapping and a hard break");
});
