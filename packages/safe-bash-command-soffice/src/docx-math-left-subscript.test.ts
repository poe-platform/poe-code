import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
const document = (lower: string, upper: string, prose: boolean, base = "x") => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  (prose ? '<w:r><w:t xml:space="preserve">Before </w:t></w:r>' : '') +
  `<m:oMath><m:sPre><m:sub>${lower}</m:sub><m:sup>${upper}</m:sup><m:e>${run(base)}</m:e></m:sPre></m:oMath>` +
  (prose ? '<w:r><w:t xml:space="preserve"> After</w:t></w:r>' : '') +
  '</w:p><w:p><w:r><w:t>Next line</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>')});

// Matbee 2.7.2 / LibreOffice WASM: lower-left 1/2, 1/88 and g/p have
// baselines 2.80pt and 11.85pt below x; the upper scalar remains 6pt above it.
// Nested stacks must extend down another operand row, keeping the top row
// on the same separation line. They must not receive a fixed fraction shift.
// Horizontal origins below are also recorded from that WASM build (core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1), relative to the base glyph.
const samples = [
  {name: "g base", base: "g", lower: fraction(run("1"), run("2")), text: "g123", baselines: [0, -2.8, -11.85, 6], rules: 1, x: [0, -4.95, -4.95, -4.35]},
  {name: "H base", base: "H", lower: fraction(run("1"), run("2")), text: "H123", baselines: [0, -2.8, -11.85, 6], rules: 1, x: [0, -5.1, -5.1, -4.5]},
  {name: "digits", lower: fraction(run("1"), run("2")), text: "x123", baselines: [0, -2.8, -11.85, 6], rules: 1, ruleWidth: 4.37, x: [0, -5.1, -5.1, -4.5]},
  {name: "wide denominator", lower: fraction(run("1"), run("88")), text: "x1883", baselines: [0, -2.8, -11.85, -11.85, 6], rules: 1, ruleWidth: 8.17, x: [0, -6.95, -8.8, -5.2, -4.5]},
  {name: "descenders", lower: fraction(run("g"), run("p")), text: "xgp3", baselines: [0, -2.8, -11.85, 6], rules: 1, ruleWidth: 5.32, x: [0, -5.5, -5.25, -4.5]},
  {name: "nested numerator", lower: fraction(fraction(run("1"), run("2")), run("4")), text: "x1243", baselines: [0, -2.8, -11.85, -20.9, 6], rules: 2, x: [0, -5.8, -5.8, -5.85, -4.5]},
  {name: "nested denominator", lower: fraction(run("1"), fraction(run("2"), run("4"))), text: "x1243", baselines: [0, -2.8, -11.85, -20.9, 6], rules: 2},
  {name: "simple scripts", lower: run("2"), text: "x23", baselines: [0, -2.8, 6], rules: 0},
  // An upper fraction must leave the proven lower scalar baseline unchanged.
  {name: "upper fraction control", lower: run("3"), upper: fraction(run("1"), run("2")), text: "x312", baselines: [0, -2.8, 14.25, 5.2], rules: 1}
];

for (const mode of ["command", "async", "sync"] as const)
for (const prose of [false, true])
for (const sample of samples)
it(`places complete lower-left script bounds (${mode}, ${sample.name}, prose=${prose})`, async () => {
  const input = document(sample.lower, sample.upper ?? run("3"), prose, sample.base), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    const text = (prose ? `Before ${sample.text} After` : sample.text) + "Next line";
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text);
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), text.split(/\s+/).join(""));
    const math = glyphs.slice(prose ? 7 : 0, (prose ? 7 : 0) + sample.text.length), base = math[0]!;
    for (const [index, glyph] of math.entries()) {
      assert.ok(Math.abs(glyph.fontSize - (index ? 7.2 : 12)) < 0.001);
      if (sample.x) {
        const offset = glyph.matrix[4] - base.matrix[4];
        assert.ok(Math.abs(offset - sample.x[index]!) < 0.06,
          `${glyph.unicode} horizontal origin: ${offset}, expected ${sample.x[index]}`);
      }
      const relative = glyph.baselineY - base.baselineY;
      assert.ok(Math.abs(relative - sample.baselines[index]!) < (!sample.rules ? 0.002 : 0.06),
        `${glyph.unicode} baseline: ${relative}, expected ${sample.baselines[index]}`);
    }
    if (!prose && !sample.upper) assert.ok(Math.abs(792 - base.baselineY - 84.417) < 0.002, "base baseline is unchanged");
    assert.equal(paths.length, sample.rules);
    for (const path of paths) {
      assert.ok(Math.abs(path.strokeWidth - 0.36) < 0.001, "fraction rules retain their script-scaled thickness");
      const points = path.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
      assert.equal(points.length, 2);
      assert.equal(points[0]!.y, points[1]!.y);
      assert.ok(points[1]!.x > points[0]!.x);
      if (sample.ruleWidth !== undefined) {
        assert.ok(Math.abs(points[1]!.x - points[0]!.x - sample.ruleWidth) < 0.002, "rule width is unchanged");
        assert.ok(Math.abs(points[0]!.y - base.baselineY + 4.925) < 0.06, "rule moves with its operands to the WASM baseline");
      }
      if (!sample.upper) {
        assert.ok(points[0]!.y < math[1]!.baselineY);
        assert.ok(points[0]!.y > math.at(-2)!.baselineY);
      }
    }
    if (prose) {
      const after = glyphs.slice(7 + sample.text.length, -9);
      assert.ok(Math.min(...math.map(glyph => glyph.bbox[0])) > glyphs[5]!.bbox[2], "scripts clear preceding prose");
      assert.ok(Math.max(...math.map(glyph => glyph.bbox[2])) < after[1]!.bbox[0], "base clears following prose");
      assert.equal(after[1]!.baselineY, glyphs[0]!.baselineY);
    }
    assert.ok(Math.min(...math.map(glyph => glyph.bbox[1])) > Math.max(...glyphs.slice(-9).map(glyph => glyph.bbox[3])), "complete scripts reserve space above the next line");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
