import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-horizontal-scale/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
// Recorded from LibreOffice WASM 24.8.8, converter 2.7.2; no oracle runs in tests.
for (const route of ["command", "async", "sync"] as const) for (const sample of measurements)
it(`preserves horizontal scaling ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-horizontal-scale/${sample.name}.docx`, import.meta.url)));
  // Exporters omit different invisible wrapping spaces; compare visible glyphs.
  const allGlyphs = await convert(input, route), glyphs = allGlyphs.filter(g => g.unicode !== " ");
  const expectedGlyphs = [...sample.text].flatMap((char, index) => char === " " ? [] : [{char, sourceIndex: index, origin: sample.origins[index]!}]);
  const expectedText = expectedGlyphs.map(g => g.char).join("");
  assert.equal(glyphs.map(g => g.unicode).join(""), expectedText);
  const firstH = expectedText.indexOf("H"), anchor = glyphs[firstH]!, reference = expectedGlyphs[firstH]!.origin;
  for (let index = 0; index < glyphs.length; index++) {
    const glyph = glyphs[index]!, expected = expectedGlyphs[index]!.origin;
    assert.ok(Math.abs(glyph.fontSize / glyph.matrix[0] - 12) < 0.00001);
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
    if (glyph.unicode === "H" && !sample.name.endsWith("-1")) {
      // The unspaced control already differs by 0.012pt per Arial space.
      assert.ok(Math.abs(glyph.matrix[4] - anchor.matrix[4] - (expected[0]! - reference[0]!)) < 0.3,
        `glyph ${index} x: ${glyph.matrix[4] - anchor.matrix[4]}, expected ${expected[0]! - reference[0]!}`);
      if (index > firstH && expectedGlyphs[index - 1]!.char === "H" && expectedGlyphs[index - 1]!.sourceIndex + 1 === expectedGlyphs[index]!.sourceIndex && expectedGlyphs[index - 1]!.origin[1] === expected[1]) {
        const previous = glyphs[index - 1]!, previousExpected = expectedGlyphs[index - 1]!.origin;
        assert.ok(Math.abs(glyph.matrix[4] - previous.matrix[4] - (expected[0]! - previousExpected[0]!)) < 0.025, `glyph ${index} advance`);
      }
      assert.ok(Math.abs(glyph.baselineY - anchor.baselineY + expected[1]! - reference[1]!) < 0.06, `glyph ${index} line`);
    }
  }
  const scale = sample.name.endsWith("-50") && !sample.name.endsWith("--50") ? 0.5
    : sample.name.endsWith("-600") ? 6 : sample.name.endsWith("-1") ? 0.01
    : ["-150", "-inherited", "-split", "-wrap"].some(suffix => sample.name.endsWith(suffix)) ? 1.5 : 1;
  assert.ok(Math.abs(glyphs[firstH + 1]!.matrix[4] - anchor.matrix[4] - 8.664 * scale) < 0.001, "scaled first-pair advance");
  const start = allGlyphs.findIndex(g => g.unicode === "H"), end = allGlyphs.map(g => g.unicode).lastIndexOf("H");
  for (const [index, glyph] of allGlyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[0] / glyph.matrix[3] - (index >= start && index <= end ? scale : 1)) < 0.00001, "horizontal glyph transform");
    assert.ok(Math.abs(glyph.matrix[3] - 1) < 0.00001, "vertical glyph size");
  }
  const after = expectedText.indexOf("After"), second = expectedText.indexOf("Second");
  for (const index of [after, second]) {
    const glyph = glyphs[index]!, expected = expectedGlyphs[index]!.origin;
    assert.ok(Math.abs(glyph.matrix[4] - anchor.matrix[4] - (expected[0]! - reference[0]!)) < 0.3, `${index} neighboring run x`);
    assert.ok(Math.abs(glyph.baselineY - anchor.baselineY + expected[1]! - reference[1]!) < 0.06, `${index} neighboring baseline`);
  }
});

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const route of ["command", "sync"] as const) for (const source of ["defaults", "paragraph", "character", "reset"] as const)
it(`resolves ${source} scaling with adjacent unscaled runs (${route})`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="Paragraph"/></w:pPr>
      <w:r><w:rPr>${source === "character" || source === "reset" ? '<w:rStyle w:val="Child"/>' : ""}${source === "reset" ? '<w:w w:val="100"/>' : ""}</w:rPr><w:t>HH</w:t></w:r>
      <w:r><w:rPr><w:w w:val="100"/></w:rPr><w:t>HH</w:t></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${source === "defaults" ? '<w:w w:val="150"/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:w w:val="150"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Paragraph">${source === "paragraph" ? '<w:basedOn w:val="Base"/>' : ""}</w:style>
      <w:style w:type="character" w:styleId="Expanded"><w:name w:val="Expanded"/><w:rPr><w:w w:val="150"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Expanded"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "HHHH");
  assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - (source === "reset" ? 8.664 : 12.996)) < 0.001);
  assert.ok(Math.abs(glyphs[3]!.matrix[4] - glyphs[2]!.matrix[4] - 8.664) < 0.001);
  assert.ok(glyphs.every(g => Math.abs(g.fontSize / g.matrix[0] - 12) < 0.00001 && g.baselineY === glyphs[0]!.baselineY));
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and existing output on scaling conversion ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-horizontal-scale/character-metrics-next-body-w-150.docx", import.meta.url)));
  const previous = new TextEncoder().encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else await assert.rejects(operation, /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
