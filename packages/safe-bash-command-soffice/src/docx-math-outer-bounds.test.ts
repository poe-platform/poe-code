import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const nary = (operator: string) => `<m:nary><m:naryPr><m:chr m:val="${operator}"/></m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("3")}</m:sup><m:e>${run("i")}</m:e></m:nary>`;
function document(equation: string, before = "Before ", after = " After", width = 432) {
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
      `<w:r><w:t xml:space="preserve">${before}</w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t xml:space="preserve">${after}</w:t></w:r></w:p>` +
      `<w:sectPr><w:pgSz w:w="${(width + 180) * 20}" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>')
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDFs, reporting
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. PDF-point origins.
// Only horizontal outer bounds change; keep the existing 12pt glyphs/baseline.
const samples = [
  {text: "f", origins: [129.2], after: 138.024},
  {text: "j", origins: [130.6], after: 137.724},
  {text: "x", origins: [129.45], after: 138.774},
  {text: "W", origins: [128.7], after: 143.724},
  {text: "i", origins: [128.7], after: 135.774},
  {text: "1", origins: [128.7], after: 138.124},
  {text: "123", origins: [128.7, 134.6998, 140.6995], after: 150.324}
];
for (const mode of ["command", "async", "sync"] as const)
for (const sample of samples)
it(`reserves outer italic bounds beside prose (${mode}, ${sample.text})`, async () => {
  const input = document(run(sample.text)), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), `Before ${sample.text} After`);
    assert.equal(pdf.extractText("raw").trim(), `Before ${sample.text} After`);
    const math = glyphs.slice(7, 7 + sample.text.length), after = glyphs.find(g => g.unicode === "A")!;
    for (const [index, glyph] of math.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - sample.origins[index]!) < 0.06, `${sample.text} origin: ${glyph.matrix[4]} vs ${sample.origins[index]}`);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, sample.text === "1" || sample.text === "123" ? "LiberationSerif" : "LiberationSerif-Italic");
      assert.ok(Math.abs(glyph.baselineY - 709.053) < 0.002);
    }
    // Keep the reference's existing 0.10pt numeral/prose difference and one
    // extra twip of glyph-bound rounding outside this outer-box correction.
    assert.ok(Math.abs(after.matrix[4] - sample.after) < 0.16, `following A: ${after.matrix[4]} vs ${sample.after}`);
    assert.equal(after.baselineY, glyphs[0]!.baselineY);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const [operator, origins, after] of [
  ["∭", [128.7, 132.7, 135.05, 140.95, 136.8, 149.95], 157.074],
  ["∰", [128.7, 133, 135.35, 141.25, 137.1, 150.6], 157.674],
  ["∐", [128.7, 130.65, 133, 138.9, 134.75, 146.7], 153.774]
] as const)
it(`reserves the last operand's overhang without rearranging ${operator} and its limits`, async () => {
  const files = new Map([["/input.docx", document(nary(operator))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), `Before ${operator}i=13i After`);
  const math = glyphs.slice(7, 13);
  for (const [index, glyph] of math.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.25, `${glyph.unicode} origin: ${glyph.matrix[4]} vs ${origins[index]}`);
    assert.ok(Math.abs(glyph.fontSize - (index === 0 ? 17.5 : index === 5 ? 12 : 7.2)) < 0.001);
  }
  const following = glyphs.find(g => g.unicode === "A")!.matrix[4];
  // Compare the trailing gap independently of existing operator placement.
  assert.ok(Math.abs(following - math.at(-1)!.matrix[4] - (after - origins.at(-1)!)) < 0.2);
  assert.ok(Math.abs(following - after) < 0.27);
});

for (const convert of [runSofficeCliSync, runSofficeCli])
for (const text of ["f", "j", "x", "W"])
it(`clears immediately adjacent text (${convert.name}, ${text})`, async () => {
  const files = new Map([["/input.docx", document(run(text), "Before", "After")]]);
  const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), `Before${text}After`);
  assert.ok(glyphs[5]!.bbox[2] - 0.1 <= glyphs[6]!.bbox[0], "negative bearing clears preceding prose");
  assert.ok(glyphs[6]!.bbox[2] <= glyphs[7]!.bbox[0], "right overhang clears following prose");
  const expected = samples.find(sample => sample.text === text)!;
  assert.ok(Math.abs(glyphs[7]!.matrix[4] - (expected.after - 2 * 3.336)) < 0.16);
});

for (const convert of [runSofficeCliSync, runSofficeCli])
it(`moves an overbar with its negative-bearing operand (${convert.name})`, async () => {
  const equation = `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${run("j")}</m:e></m:bar>`;
  const files = new Map([["/input.docx", document(equation, "Before", "After")]]);
  const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {glyphs, paths} = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(paths.length, 1);
  const points = paths[0]!.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
  assert.ok(Math.abs(glyphs[6]!.matrix[4] - (90 + Math.round(6034 * 12 / 2048 * 20) / 20 + 1.9)) < 0.002, "j reserves its 1.9pt left bearing");
  assert.ok(Math.abs(points[0]!.x - glyphs[6]!.matrix[4] + 1.326) < 0.06, "bar follows the operand italic left edge");
  assert.ok(Math.abs(points[1]!.x - points[0]!.x - 4.323) < 0.1, "bar matches the WASM italic width");
  assert.ok(points.every(point => point.y > glyphs[6]!.baselineY));
});

for (const convert of [runSofficeCliSync, runSofficeCli])
it(`wraps following prose when the outer equation rectangle fills the line (${convert.name})`, async () => {
  // The 72pt line fits the advance-only f plus After (70.704pt), but the
  // complete italic rectangle makes it 73.368pt. The digit control still fits.
  for (const [text, width, wraps] of [["f", 72, true], ["f", 74, false], ["1", 74, false]] as const) {
    const files = new Map([["/input.docx", document(run(text), "Before ", " After", width)]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const before = glyphs[0]!, after = glyphs.find(g => g.unicode === "A")!;
    assert.equal(after.baselineY < before.baselineY, wraps, `${text}, ${width}pt line`);
    assert.ok(glyphs.every(g => g.bbox[2] <= 90 + width));
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), `Before${text}After`);
  }
});
