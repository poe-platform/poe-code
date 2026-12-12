import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const sub = (base: string, lower: string, upper = "") => `<m:s${upper ? "SubSup" : "Sub"}><m:e>${base}</m:e><m:sub>${lower}</m:sub>${upper ? `<m:sup>${upper}</m:sup>` : ""}</m:s${upper ? "SubSup" : "Sub"}>`;
const fraction = `<m:f><m:num>${run("1")}</m:num><m:den>${run("2")}</m:den></m:f>`;
const document = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath>' +
  equation + '</m:oMath></w:p><w:p><w:r><w:t>Next line</w:t></w:r></w:p></w:body></w:document>')});

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM baselines,
// relative to the base (positive upwards). Font quantization below 7.2pt is
// separate; allow 0.08pt for the accumulated device rounding of nested scripts.
const samples = [
  {name: "simple", equation: sub(run("x"), run("1")), text: "x1", baselines: [0, -2.8]},
  {name: "combined", equation: sub(run("x"), run("1"), run("2")), text: "x12", baselines: [0, -2.8]},
  {name: "descenders", equation: sub(run("g"), run("p")), text: "gp", baselines: [0, -2.8]},
  {name: "combined letters", equation: sub(run("g"), run("p"), run("H")), text: "gpH", baselines: [0, -2.8]},
  {name: "fraction", equation: sub(run("x"), fraction), text: "x12", baselines: [0, -2.8, -11.85]},
  {name: "nested", equation: sub(run("0"), sub(run("1"), sub(run("2"), sub(run("3"), run("4"))))), text: "01234", baselines: [0, -2.8, -4.5, -5.55, -7.1]}
];

for (const mode of ["command", "async", "sync"] as const)
for (const sample of samples)
it(`matches right-subscript vertical baselines (${mode}, ${sample.name})`, async () => {
  const input = document(sample.equation), original = input.slice();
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
    assert.equal(pdf.getPageCount(), 1);
    const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text + "Next line");
    const math = glyphs.slice(0, sample.text.length), base = math[0]!;
    for (const [index, expected] of sample.baselines.entries()) {
      const relative = math[index]!.baselineY - base.baselineY;
      assert.ok(Math.abs(relative - expected) < 0.08, `${math[index]!.unicode} baseline: ${relative}, expected ${expected}`);
    }
    const sizes = sample.name === "nested" ? [12, 7.2] : math.map((_, index) => index ? 7.2 : 12);
    for (const [index, size] of sizes.entries()) assert.ok(Math.abs(math[index]!.fontSize - size) < 0.001);
    if (sample.name.startsWith("combined")) {
      // This change must preserve the independent superscript placement.
      const upper = sample.text.at(-1)!;
      const control = new Map([["/control.docx", document(`<m:sSup><m:e>${run(sample.text[0]!)}</m:e><m:sup>${run(upper)}</m:sup></m:sSup>`)]]);
      assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/control.docx"], control).exitCode, 0);
      const glyphs = PdfDocument.load(control.get("/control.pdf")!).getPage(0).evaluateDisplayList().glyphs;
      assert.ok(Math.abs(math[2]!.baselineY - base.baselineY - (glyphs[1]!.baselineY - glyphs[0]!.baselineY)) < 0.001);
      assert.ok(math[2]!.bbox[1] > math[1]!.bbox[3], "combined scripts do not overlap");
    }
    assert.equal(paths.length, sample.name === "fraction" ? 1 : 0);
    if (paths.length) {
      assert.ok(Math.abs(paths[0]!.strokeWidth - 0.36) < 0.001);
      const points = paths[0]!.segments.flatMap(point => point.kind === "move" || point.kind === "line" ? [point] : []);
      assert.equal(points.length, 2);
      assert.ok(Math.abs(points[1]!.x - points[0]!.x - 4.37) < 0.002, "fraction width is preserved");
      assert.ok(Math.abs(math[1]!.baselineY - math[2]!.baselineY - 9.05) < 0.06, "fraction gap is preserved");
      assert.ok(points[0]!.y < math[1]!.baselineY && points[0]!.y > math[2]!.bbox[3], "rule clears both operands");
    }
    assert.ok(Math.min(...math.map(glyph => glyph.bbox[1])) > Math.max(...glyphs.slice(sample.text.length).map(glyph => glyph.bbox[3])), "complete script bounds clear the next line");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
