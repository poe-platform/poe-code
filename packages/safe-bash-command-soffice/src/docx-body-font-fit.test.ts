import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-body-font-fit/metrics.json" with {type: "json"};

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
// LibreOffice WASM 24.8.8, converter 2.7.2, source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// The PDF writer may round painted advances after the font-based line-fit decision.
for (const route of ["command", "async", "sync"] as const) for (const sample of measurements)
it(`fits body words using resolved font advances: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-font-fit/${sample.name}.docx`, import.meta.url)));
  const glyphs = (await convert(input, route)).filter(g => g.unicode !== " ");
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of glyphs.entries()) {
    const origin = sample.origins[index]!;
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
    assert.ok(Math.abs(glyph.baselineY - (792 - origin[1]!)) < 0.06, `glyph ${index} baseline ${glyph.baselineY}, expected ${792 - origin[1]!}`);
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.3, `glyph ${index} x`);
  }
});

// Independent sums of the bundled fonts' hmtx advances (fontkit, 12pt), before
// PDF thousandth-em rounding, with kerning explicitly disabled. Include boundaries
// on both sides of PDF metrics.
// Vary margins on fixed Letter paper so Writer's paper-size snapping cannot move the boundary.
const controls = [
  {family: "Times New Roman", style: "Italic", word: "Wide", count: 6, raw: 162.9375, width: 162.95},
  {family: "Carlito", style: "Regular", word: "Hello", count: 3, raw: 81.275390625, width: 81.25},
  {family: "Arial", style: "Regular", word: "Hello", count: 3, raw: 88.705078125, width: 88.7},
  {family: "Arial", style: "Regular", word: "Orbit", count: 6, raw: 172.693359375, width: 172.7},
  {family: "Arial", style: "Bold", word: "Hello", count: 6, raw: 192.697265625, width: 192.7},
];
for (const route of ["command", "sync"] as const) for (const sample of controls)
for (const split of [false, true])
it(`resolves nearby ${sample.family} ${sample.style} ${sample.word} boundary (${route}, split=${split})`, async () => {
  const text = Array(sample.count).fill(sample.word).join(" ");
  const format = `<w:rPr><w:rFonts w:ascii="${sample.family}"/><w:sz w:val="24"/><w:kern w:val="0"/>${sample.style.includes("Bold") ? "<w:b/>" : ""}${sample.style.includes("Italic") ? "<w:i/>" : ""}</w:rPr>`;
  const runs = (split ? [...text] : [text]).map(value => `<w:r>${format}<w:t xml:space="preserve">${value}</w:t></w:r>`).join("");
  for (const width of [sample.width - 0.05, sample.width, sample.width + 0.05]) {
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${runs}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1200" w:right="${Math.round((552 - width) * 20)}" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`;
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(xml)});
    const glyphs = (await convert(input, route)).filter(g => g.unicode !== " ");
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.word.repeat(sample.count));
    const firstLine = glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY).map(g => g.unicode).join("");
    assert.equal(firstLine, sample.word.repeat(sample.count - (sample.raw > width ? 1 : 0)), `${width}pt frame, ${sample.raw}pt font advance`);
  }
});

for (const route of ["command", "sync"] as const) for (const scale of [50, 150]) for (const spacing of [-20, 20])
it(`fits transformed font advances (${route}, ${scale}%, ${spacing}twips)`, async () => {
  const text = "Hello Hello Hello", raw = 88.705078125 * scale / 100 + (text.length - 1) * spacing / 20;
  // Choose the adjacent authored twip widths around the transformed font advance.
  for (const width of [Math.floor(raw * 20) / 20, Math.ceil(raw * 20) / 20]) {
    const format = `<w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/><w:w w:val="${scale}"/><w:spacing w:val="${spacing}"/></w:rPr>`;
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r>${format}<w:t>${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1200" w:right="${Math.round((552 - width) * 20)}" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`;
    const glyphs = (await convert(createStoredZipArchive({"word/document.xml": new TextEncoder().encode(xml)}), route)).filter(g => g.unicode !== " ");
    assert.equal(glyphs.map(g => g.unicode).join(""), "HelloHelloHello");
    assert.equal(glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY).map(g => g.unicode).join(""), raw > width ? "HelloHello" : "HelloHelloHello");
    for (const glyph of glyphs) {
      assert.ok(Math.abs(glyph.fontSize / glyph.matrix[0] - 12) < 0.00001);
      assert.equal(glyph.matrix[0] / glyph.matrix[3], scale / 100);
    }
  }
});
