import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import measurements from "./fixtures/docx-subscript/metrics.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync" | "async") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "command" ? await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  }) : await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
  assert.deepEqual(input, original);
  return PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
}

// Recorded LibreOffice WASM 24.8.8 glyph sizes and baselines; no runtime oracle.
for (const mode of ["command", "sync", "async"] as const) for (const {name, size, baseline, scriptBaseline, nextBaseline} of measurements)
it(`matches DOCX ${name} (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-subscript/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, mode);
  assert.equal(pdf.pageCount, 1);
  const {glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  for (const [index, glyph] of glyphs.entries()) {
    const expectedSize = glyph.unicode === "X" ? size : 12;
    const expectedBaseline = glyph.unicode === "X" ? scriptBaseline : index >= 14 ? nextBaseline : baseline;
    assert.ok(Math.abs(glyph.fontSize - expectedSize) < 0.001, `${glyph.unicode} size ${glyph.fontSize}`);
    assert.ok(Math.abs(glyph.baselineY - expectedBaseline) < 0.06, `${glyph.unicode} baseline ${glyph.baselineY}, expected ${expectedBaseline}`);
  }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:kern w:val="0"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function styledFixture(inherited: boolean, bidi: boolean) {
  const sub = inherited ? '<w:rStyle w:val="Child"/>' : '<w:vertAlign w:val="subscript"/>';
  const body = run("A") + run("B", sub) + run("C", sub + '<w:b/><w:color w:val="FF0000"/>')
    + run("D", (inherited ? sub : "") + '<w:vertAlign w:val="baseline"/>') + run("E");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:pPr>${bidi ? '<w:bidi/>' : ''}</w:pPr>${body}</w:p><w:p>${run("Following")}</w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:vertAlign w:val="subscript"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}
for (const mode of ["command", "sync"] as const) for (const bidi of [false, true])
it(`preserves inherited subscript, baseline reset and styled split runs (${mode}, bidi ${bidi})`, async () => {
  const results = [];
  for (const inherited of [false, true]) {
    const pdf = await convert(styledFixture(inherited, bidi), mode);
    const {glyphs} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFollowing");
    for (const glyph of glyphs) {
      const sub = glyph.unicode === "B" || glyph.unicode === "C";
      assert.equal(glyph.fontSize, sub ? 7 : 12);
      if (glyph.unicode === "D" || sub) assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY + (sub ? 1 : 0)) < 0.001);
    }
    assert.deepEqual(glyphs[2]!.color, {r: 1, g: 0, b: 0});
    assert.equal(glyphs[2]!.fontName, "LiberationSans-Bold");
    results.push(glyphs.map(g => [g.unicode, g.fontSize, g.baselineY, g.matrix]));
  }
  assert.deepEqual(results[0], results[1]);
});
