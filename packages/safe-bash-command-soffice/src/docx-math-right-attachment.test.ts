import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const script = (base: string, sub: string, sup: string) => {
  const kind = sub && sup ? "sSubSup" : sub ? "sSub" : "sSup";
  return `<m:${kind}><m:e>${base}</m:e>${sub ? `<m:sub>${sub}</m:sub>` : ""}${sup ? `<m:sup>${sup}</m:sup>` : ""}</m:${kind}>`;
};

// Recorded LibreOffice WASM (@matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1) horizontal origins in pt,
// relative to the base. Vertical placement is an independent behavior gap.
const samples = [
  {text: "x1", equation: script(run("x"), run("1"), ""), x: [0, 5.9]},
  {text: "x2", equation: script(run("x"), "", run("2")), x: [0, 5.95]},
  {text: "x12", equation: script(run("x"), run("1"), run("2")), x: [0, 5.9, 5.95]},
  {text: "gp", equation: script(run("g"), run("p"), ""), x: [0, 7.1]},
  {text: "gH", equation: script(run("g"), "", run("H")), x: [0, 6.75]},
  {text: "gpH", equation: script(run("g"), run("p"), run("H")), x: [0, 7.1, 6.75]}
];
for (const kind of ["sub", "sup"]) {
  let equation = run("4");
  for (const digit of ["3", "2", "1", "0"]) equation = script(run(digit), kind === "sub" ? equation : "", kind === "sup" ? equation : "");
  samples.push({text: "01234", equation, x: [0, 6.2, 9.85, 12.05, 13.5]});
}

for (const mode of ["command", "async", "sync"] as const)
for (const [index, sample] of samples.entries())
it(`attaches right scripts by operand bounds (${mode}, ${index}: ${sample.text})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath>' + sample.equation + '</m:oMath></w:p></w:body></w:document>')});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text);
    for (const [depth, glyph] of glyphs.entries()) {
      const offset = glyph.matrix[4] - glyphs[0]!.matrix[4];
      // Shared italic bounds round each edge outward to twips. At four
      // levels that differs by 0.10pt from the reference's device rounding.
      assert.ok(Math.abs(offset - sample.x[depth]!) < (depth > 2 ? 0.11 : 0.06), `${glyph.unicode}: ${offset}pt vs ${sample.x[depth]}pt`);
      if (depth) {
        const step = glyph.matrix[4] - glyphs[depth - 1]!.matrix[4];
        assert.ok(Math.abs(step - (sample.x[depth]! - sample.x[depth - 1]!)) < 0.06, "each attachment is within one twip");
      }
      const size = sample.text === "01234" ? [12, 7.2, 4.3, 2.6, 2.6][depth]! : depth ? 7.2 : 12;
      // Higher nesting may round to the PDF device; base and first script stay exact.
      assert.ok(Math.abs(glyph.fontSize - size) < (depth > 1 && sample.text === "01234" ? 0.025 : 0.001));
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

const fraction = (numerator: string, denominator: string) => `<m:f><m:num>${numerator}</m:num><m:den>${denominator}</m:den></m:f>`;
for (const convert of [runSofficeCli, runSofficeCliSync])
for (const kind of ["sub", "sup"])
for (const fractionBase of [false, true])
it(`attaches complete fractional operands (${convert.name}, ${kind}, fraction base: ${fractionBase})`, async () => {
  const operand = fraction(fraction(run("j"), run("H")), run("p"));
  const base = fractionBase ? operand : run("g"), child = fractionBase ? run("p") : operand;
  const equation = script(base, kind === "sub" ? child : "", kind === "sup" ? child : "");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath>' + equation + '</m:oMath></w:p></w:body></w:document>')});
  const files = new Map([["/input.docx", input]]);
  const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {glyphs, paths} = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), fractionBase ? "jHpp" : "gjHp");
  assert.equal(paths.length, 2);
  // The outer rule is wider than its nested fraction. Its unpainted font
  // border is part of the operand rectangle and must also clear the script.
  const points = paths[1]!.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
  assert.equal(points.length, 2);
  if (fractionBase) {
    const scriptLeft = glyphs[3]!.matrix[4] - 0.8; // italic p at 7.2pt
    assert.ok(Math.abs(scriptLeft - points[1]!.x - 12 / 20) < 0.002);
  } else {
    const fractionLeft = points[0]!.x - 7.2 / 20;
    assert.ok(Math.abs(fractionLeft - glyphs[0]!.matrix[4] - 6.3) < 0.002);
  }
  for (const [index, glyph] of glyphs.entries()) {
    const size = fractionBase ? index === 3 ? 7.2 : 12 : index === 0 ? 12 : 7.2;
    assert.ok(Math.abs(glyph.fontSize - size) < 0.001);
  }
  assert.deepEqual(files.get("/input.docx"), input);
});
