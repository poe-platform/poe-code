import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const red = '<w:color w:val="FF0000"/>';
const black = '<w:color w:val="000000"/>';
const style = (id: string, properties: string, base = "", type = "paragraph") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
// Explicit monospaced metrics keep color inheritance independent of kerning.
function fixture(kind: "footnote" | "endnote", definitions = "", paragraph = "", body = "", label = "", implicit = false) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph ? `<w:pStyle w:val="${paragraph}"/>` : ""}</w:pPr><w:r><w:rPr>${label}</w:rPr><w:${kind}Ref/></w:r><w:r><w:rPr>${body}</w:rPr><w:t>NOTE</w:t></w:r><w:r><w:t>After</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${implicit ? "" : '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>'}${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
async function convert(input: Uint8Array, mode: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}
const geometry = (glyphs: Awaited<ReturnType<typeof convert>>) => glyphs.map(({unicode, matrix, advanceWidth, fontSize, fontName}) => ({unicode, matrix: matrix.map(value => Math.round(value * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontSize, fontName}));

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) {
  // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: paragraph red paints
  // both number and body; direct/character body red leaves the number black.
  it(`${kind} retains generated label and body colors (${mode})`, async t => {
    const control = await convert(fixture(kind), mode);
    for (const [name, definitions, paragraph, body, labelRed, bodyRed, afterRed] of [
      ["default black", "", "", "", false, false, false],
      ["paragraph red", style("Note", red), "Note", "", true, true, true],
      ["paragraph basedOn red", style("Base", red) + style("Note", "", "Base"), "Note", "", true, true, true],
      ["body-only red", "", "", red, false, true, false],
      ["character-only red", style("Red", red, "", "character"), "", '<w:rStyle w:val="Red"/>', false, true, false],
      ["body black reset", style("Note", red), "Note", black, true, false, true],
      ["paragraph black reset", style("Base", red) + style("Note", black, "Base"), "Note", red, false, true, false]
    ] as const) await t.test(`${kind} retains ${name} on its generated label and body (${mode})`, async () => {
      const glyphs = await convert(fixture(kind, definitions, paragraph, body), mode);
      assert.deepEqual(geometry(glyphs), geometry(control), "color preserves numbering, fonts and geometry");
      const text = glyphs.map(glyph => glyph.unicode).join("");
      const start = text.indexOf("NOTE"), marker = kind === "footnote" ? "1" : "i";
      assert.ok(start > 0, text);
      assert.equal(text.slice(start - 1), marker + "NOTEAfter");
      for (const [index, glyph] of glyphs.entries()) {
        const expected = index < start - 1 ? false : index === start - 1 ? labelRed : index < start + 4 ? bodyRed : afterRed;
        assert.deepEqual(glyph.color, {r: Number(expected), g: 0, b: 0}, `color at ${index}: ${glyph.unicode}`);
      }
    });
  });
  it(`${kind} preserves authored label RGB overrides (${mode})`, async () => {
    const glyphs = await convert(fixture(kind, style("Note", red), "Note", "", '<w:color w:val="0000FF"/>'), mode);
    const start = glyphs.map(glyph => glyph.unicode).join("").indexOf("NOTE");
    assert.ok(start > 0);
    assert.deepEqual(glyphs[start - 1]!.color, {r: 0, g: 0, b: 1});
    assert.ok(glyphs.slice(start).every(glyph => glyph.color.r === 1 && glyph.color.g === 0 && glyph.color.b === 0));
  });
}

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} retains recorded proportional label color origins (${mode})`, async () => {
  const control = await convert(fixture(kind, "", "", "", "", true), mode);
  const glyphs = await convert(fixture(kind, "", "", red, "", true), mode);
  const start = glyphs.map(glyph => glyph.unicode).join("").indexOf("NOTE");
  const expected = geometry(control);
  // LibreOffice WASM 24.8.8 completes NOTE in twips and restarts After's ft ligature.
  for (const [offset, shift] of [0.005, 0.005, -0.050, -0.017].entries()) {
    const matrix = expected[start + 4 + offset]!.matrix;
    matrix[4] = Math.round((matrix[4]! + shift) * 1000) / 1000;
  }
  assert.deepEqual(geometry(glyphs), expected);
  assert.ok(glyphs.slice(start, start + 4).every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
});
