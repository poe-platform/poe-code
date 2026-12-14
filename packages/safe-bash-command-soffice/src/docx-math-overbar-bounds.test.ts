import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const bar = (operand: string) => `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${operand}</m:e></m:bar>`;
const document = (equation: string) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    `<w:r><w:t>Before</w:t></w:r><m:oMath>${equation}</m:oMath><w:r><w:t>After</w:t></w:r></w:p>` +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>'),
  "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>')
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDFs, LibreOffice
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Width, left edge relative to
// operand origin, and rise are PDF points. The surrounding Arial prose uses
// original hmtx layout advances (Before = 6034 at 2048 UPEM), then Writer
// places the inline equation on its whole-twip layout grid. Keep the existing
// outer equation rectangles independently of the rounded PDF glyph advances.
const equationLeft = 90 + Math.round(6034 * 12 / 2048 * 20) / 20;
const samples = [
  {text: "j", width: 4.323, left: -1.326, rise: 9.330, origin: equationLeft + 1.9, after: equationLeft + 5.6},
  {text: "i", width: 2.384, left: 0.584, rise: 9.330, origin: equationLeft, after: equationLeft + 3.6},
  {text: "f", width: 4.622, left: 0.049, rise: 9.826, origin: equationLeft + 0.5, after: equationLeft + 5.85},
  {text: "x", width: 5.369, left: -0.148, rise: 6.898, origin: equationLeft + 0.75, after: equationLeft + 6.65},
  {text: "W", width: 10.311, left: 0.546, rise: 9.231, origin: equationLeft, after: equationLeft + 11.55},
  {text: "123", width: 16.907, left: 0.547, rise: 9.330, origin: equationLeft, after: equationLeft + 18.2}
];
for (const mode of ["command", "sync"] as const)
for (const sample of samples)
it(`sizes and centers the overbar on its italic rectangle (${mode}, ${sample.text})`, async () => {
  const input = document(bar(run(sample.text))), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `Before${sample.text}After`);
    assert.equal(paths.length, 1);
    const points = paths[0]!.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
    assert.equal(points.length, 2);
    const operand = glyphs[6]!;
    const width = points[1]!.x - points[0]!.x, left = points[0]!.x - operand.matrix[4];
    // Existing twip-rounded bounds and WASM's inclusive device rectangle
    // differ by less than 0.1pt; nominal-advance bars fail these tolerances.
    assert.ok(Math.abs(width - sample.width) < 0.1, `width ${width}, expected ${sample.width}`);
    assert.ok(Math.abs(left - sample.left) < 0.06, `left ${left}, expected ${sample.left}`);
    assert.ok(Math.abs(points[0]!.y - operand.baselineY - sample.rise) < 0.04);
    assert.equal(points[0]!.y, points[1]!.y);
    assert.equal(paths[0]!.strokeWidth, 0.4);
    assert.equal(operand.fontSize, 12);
    assert.ok(Math.abs(operand.matrix[4] - sample.origin) < 0.002);
    assert.ok(Math.abs(glyphs[6 + sample.text.length]!.matrix[4] - (sample.after + 0.1)) < 0.002);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const nested of [false, true])
it(`spans separate italic runs${nested ? " inside another overbar" : ""}`, async () => {
  const operand = run("j") + run("W");
  const files = new Map([["/input.docx", document(bar(nested ? bar(operand) : operand))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {glyphs, paths} = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforejWAfter");
  assert.equal(paths.length, nested ? 2 : 1);
  for (const path of paths) {
    const points = path.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
    assert.ok(Math.abs(points[0]!.x - glyphs[6]!.matrix[4] + 1.326) < 0.06, "left edge follows the negative-bearing first run");
    assert.ok(Math.abs(points[1]!.x - glyphs[7]!.matrix[4] - 10.857) < 0.1, "right edge follows the wide last run");
    assert.equal(path.strokeWidth, 0.4);
  }
  if (nested) {
    const heights = paths.map(path => path.segments.flatMap(point => point.kind === "move" ? [point.y] : []));
    assert.ok(heights[1]![0]! > heights[0]![0]!, "outer bar clears the inner ornament");
  }
});
