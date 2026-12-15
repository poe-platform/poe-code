import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-kerning-wrap-space/reference.json" with {type: "json"};

// Recorded LibreOffice WASM: @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare raw blank glyphs.
for (const route of ["sync", "async"] as const)
for (const sample of reference)
it(`retains fitting kerned wrap spaces: ${sample.font}, ${sample.width}, ${sample.kern} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-kerning-wrap-space/${sample.name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!, position = expected[3] as number[];
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.baselineY - (792 - position[1]!)) < 0.001);
    assert.ok(Math.abs(glyph.matrix[4] - position[0]!) < 0.001);
  }
});

for (const alignment of ["left", "center", "right", "both"])
for (const ending of ["wrap", "manual", "final"])
it(`preserves split styled spaces at ${ending} boundaries with ${alignment} alignment`, async () => {
  const run = (text: string, color = "000000") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:color w:val="${color}"/></w:rPr>${text}</w:r>`;
  const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="${alignment}"/><w:spacing w:line="360" w:lineRule="exact"/></w:pPr>${run(text("Row 001 alpha beta"))}${run(text(" "), "FF0000")}${run(text(" "), "0000FF")}${ending === "final" ? "" : run(`${ending === "manual" ? "<w:br/>" : ""}${text("gamma delta epsilon.")}`)}</w:p><w:sectPr><w:pgSz w:w="6240" w:h="15840"/><w:pgMar w:top="1800" w:bottom="1800" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
  const outputs = [];
  for (const route of [runSofficeCliSync, runSofficeCli]) {
    const files = new Map([["/input.docx", input]]), original = input.slice();
    const result = await route(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":true}}', "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    outputs.push(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs);
  }
  assert.equal(outputs[0]!.map(g => g.unicode).join(""), outputs[1]!.map(g => g.unicode).join(""));
  if (ending === "wrap" && alignment === "left") {
    const spaces = outputs[0]!.filter(g => g.unicode === " " && (g.color.r || g.color.b));
    assert.deepEqual(spaces.map(g => g.color), [{r: 1, g: 0, b: 0}, {r: 0, g: 0, b: 1}]);
    assert.ok(spaces.every(g => g.mcid !== undefined));
    assert.equal(spaces[0]!.baselineY, outputs[0]![0]!.baselineY);
  }
});
