import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, LibreOffice core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: offsets in pt from the first
// numerator, positive upward. X values preserve the existing attachment.
const samples = [
  {name: "italic bearings", base: fraction(run("f"), run("j")), text: "fj23", y: [0, -15.1, -17.5, 6], x: [0, 1.525, -5.3, -5.45], rules: [[-1.1, 7.1, -3.5]]},
  {name: "digits", base: fraction(run("1"), run("2")), text: "1234", y: [0, -15.1, -17.5, 6], x: [0, 0.05, -5, -5.15], rules: [[-0.65, 7.3, -3.5]]},
  {name: "descenders", base: fraction(run("g"), run("p")), text: "gp23", y: [0, -15.1, -17.5, 6], x: [0, 0.375, -5.775, -5.925], rules: [[-1.6, 8.85, -3.5]]},
  {name: "nested numerator", base: fraction(fraction(run("1"), run("2")), run("3")), text: "12345", y: [0, -15.1, -30.2, -32.6, 6], x: [0, 0.05, -0.075, -6.35, -6.2], rules: [[-0.65, 7.3, -3.5], [-1.85, 9.7, -18.6]]},
  {name: "nested denominator", base: fraction(run("1"), fraction(run("2"), run("3"))), text: "12345", y: [0, -15.1, -30.2, -32.6, 6], x: [0, 0.05, -0.075, -6.425, -6.275], rules: [[-0.75, 7.45, -18.6], [-1.95, 9.85, -3.5]]},
  // A compound expression must retain the nested fraction's bottom alignment,
  // even when the last operand is scalar. Its x is on the equation baseline.
  {name: "compound base", base: fraction(run("1"), fraction(run("2"), run("3"))) + run("x"), text: "123x45", y: [0, -15.1, -30.2, -6.94, -32.6, 6], rules: [[-0.75, 7.45, -18.6], [-1.95, 9.85, -3.5]]}
];

for (const mode of ["command", "async", "sync"] as const)
for (const sample of samples)
it(`aligns lower-left scripts to the complete base (${mode}, ${sample.name})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    `<m:oMath><m:sPre><m:sub>${run(sample.text.at(-2)!)}</m:sub><m:sup>${run(sample.text.at(-1)!)}</m:sup><m:e>${sample.base}</m:e></m:sPre></m:oMath>` +
    '</w:p><w:p><w:r><w:t>Next line</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>')});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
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
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text + "Next line");
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), sample.text + "Nextline");
    const math = glyphs.slice(0, sample.text.length), base = math[0]!;
    assert.ok(Math.abs(792 - base.baselineY - 84.417) < 0.002, "first numerator baseline stays fixed");
    for (const [index, glyph] of math.entries()) {
      assert.ok(Math.abs(glyph.fontSize - (index < math.length - 2 ? 12 : 7.2)) < 0.001);
      const y = glyph.baselineY - base.baselineY;
      assert.ok(Math.abs(y - sample.y[index]!) < 0.06, `${glyph.unicode} baseline: ${y}, expected ${sample.y[index]}`);
      if (sample.x) assert.ok(Math.abs(glyph.matrix[4] - base.matrix[4] - sample.x[index]!) < 0.002, "horizontal attachment stays fixed");
    }
    assert.equal(paths.length, sample.rules.length);
    for (const [index, path] of paths.entries()) {
      assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
      const points = path.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
      assert.equal(points.length, 2);
      const [x, width, y] = sample.rules[index]!;
      assert.ok(Math.abs(points[0]!.x - base.matrix[4] - x!) < 0.06, "rule attachment stays fixed");
      assert.ok(Math.abs(points[1]!.x - points[0]!.x - width!) < 0.06, "rule width stays fixed");
      assert.ok(Math.abs(points[0]!.y - base.baselineY - y!) < 0.06, "rule baseline stays fixed");
    }
    assert.ok(Math.min(...math.map(glyph => glyph.bbox[1])) > Math.max(...glyphs.slice(-9).map(glyph => glyph.bbox[3])), "scripts reserve space above the next line");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
