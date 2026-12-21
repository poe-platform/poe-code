import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-character-spacing/metrics.json" with {type: "json"};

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
it(`preserves character spacing ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-character-spacing/${sample.name}.docx`, import.meta.url)));
  // Exporters omit different invisible wrapping spaces; compare visible glyphs.
  const glyphs = (await convert(input, route)).filter(g => g.unicode !== " ");
  const expectedGlyphs = [...sample.text].flatMap((char, index) => char === " " ? [] : [{char, origin: sample.origins[index]!}]);
  const expectedText = expectedGlyphs.map(g => g.char).join("");
  assert.equal(glyphs.map(g => g.unicode).join(""), expectedText);
  const firstH = expectedText.indexOf("H"), anchor = glyphs[firstH]!, reference = expectedGlyphs[firstH]!.origin;
  for (let index = 0; index < glyphs.length; index++) {
    const glyph = glyphs[index]!, expected = expectedGlyphs[index]!.origin;
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
    if (glyph.unicode === "H") {
      // The unspaced control already differs by 0.012pt per Arial space.
      assert.ok(Math.abs(glyph.matrix[4] - anchor.matrix[4] - (expected[0]! - reference[0]!)) < 0.3,
        `glyph ${index} x: ${glyph.matrix[4] - anchor.matrix[4]}, expected ${expected[0]! - reference[0]!}`);
      if (index > firstH && expectedGlyphs[index - 1]!.char === "H" && expectedGlyphs[index - 1]!.origin[1] === expected[1]) {
        const previous = glyphs[index - 1]!, previousExpected = expectedGlyphs[index - 1]!.origin;
        assert.ok(Math.abs(glyph.matrix[4] - previous.matrix[4] - (expected[0]! - previousExpected[0]!)) < 0.025, `glyph ${index} advance`);
      }
      assert.ok(Math.abs(glyph.baselineY - anchor.baselineY + expected[1]! - reference[1]!) < 0.06, `glyph ${index} line`);
    }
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
it(`resolves ${source} spacing with adjacent unspaced runs (${route})`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="Paragraph"/></w:pPr>
      <w:r><w:rPr>${source === "character" || source === "reset" ? '<w:rStyle w:val="Child"/>' : ""}${source === "reset" ? '<w:spacing w:val="0"/>' : ""}</w:rPr><w:t>HH</w:t></w:r>
      <w:r><w:rPr><w:spacing w:val="0"/></w:rPr><w:t>HH</w:t></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${source === "defaults" ? '<w:spacing w:val="40"/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:spacing w:val="40"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Paragraph">${source === "paragraph" ? '<w:basedOn w:val="Base"/>' : ""}</w:style>
      <w:style w:type="character" w:styleId="Expanded"><w:name w:val="Expanded"/><w:rPr><w:spacing w:val="40"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Expanded"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const glyphs = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "HHHH");
  assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - (source === "reset" ? 8.664 : 10.656)) < 0.001);
  assert.ok(Math.abs(glyphs[3]!.matrix[4] - glyphs[2]!.matrix[4] - 8.664) < 0.001);
  assert.ok(glyphs.every(g => g.fontSize === 12 && g.baselineY === glyphs[0]!.baselineY));
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and existing output on spacing conversion ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-character-spacing/character-metrics-next-body-spacing-40.docx", import.meta.url)));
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

// LibreOffice WASM clamps 8pt tracking to -26 integer twips before PDF rounding.
for (const route of ["command", "async", "sync"] as const)
it(`clamps small-font contraction in integer twips (${route})`, async () => {
  const outputs = [];
  for (const spacing of [-40, -26]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-character-spacing/tracking-clamp-next-body-arial-${spacing}-long.docx`, import.meta.url)));
    outputs.push(await convert(input, route));
  }
  // The supplied WASM outputs are identical, including adjacent unspaced runs.
  assert.deepEqual(outputs[0], outputs[1]);
  const glyphs = outputs[0]!;
  assert.equal(glyphs.map(g => g.unicode).join(""), `Before ${"H".repeat(60)} AfterSecond body paragraph.`);
  const letters = glyphs.filter(g => g.unicode === "H");
  for (const glyph of letters) {
    assert.equal(glyph.fontSize, 8);
    assert.equal(glyph.baselineY, letters[0]!.baselineY);
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
  }
  for (const glyph of glyphs.filter(g => g.unicode !== "H")) assert.equal(glyph.fontSize, 12);
  // Existing raw-font advance rounding contributes 0.3356pt over 59 advances.
  const distance = letters.at(-1)!.matrix[4] - letters[0]!.matrix[4];
  assert.ok(Math.abs(distance - 263.9844) < 0.36, `condensed span: ${distance}`);
});
