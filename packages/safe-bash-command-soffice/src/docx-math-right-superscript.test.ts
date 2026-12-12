import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const sup = (base: string, upper: string, lower?: string) => lower === undefined
  ? `<m:sSup><m:e>${base}</m:e><m:sup>${upper}</m:sup></m:sSup>`
  : `<m:sSubSup><m:e>${base}</m:e><m:sub>${lower}</m:sub><m:sup>${upper}</m:sup></m:sSubSup>`;
const fraction = `<m:f><m:num>${run("1")}</m:num><m:den>${run("2")}</m:den></m:f>`;

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDFs (LibreOffice
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1). Positive offsets here point up.
// Compare to the base baseline so paragraph anchoring cannot hide a mismatch.
const samples = [
  {name: "digit", equation: sup(run("x"), run("2")), text: "x2", offsets: [0, 6]},
  {name: "combined digits", equation: sup(run("x"), run("2"), run("1")), text: "x12", offsets: [0, undefined, 6]},
  {name: "letters", equation: sup(run("g"), run("H")), text: "gH", offsets: [0, 6]},
  {name: "combined letters", equation: sup(run("g"), run("H"), run("p")), text: "gpH", offsets: [0, undefined, 6]},
  {name: "fraction", equation: sup(run("x"), fraction), text: "x12", offsets: [0, 14.25, 5.2]},
  {name: "nested", equation: sup(run("0"), sup(run("1"), sup(run("2"), sup(run("3"), run("4"))))),
    text: "01234", offsets: [0, 6, 9.6, 11.75, 13.05]}
];

for (const mode of ["command", "async", "sync"] as const)
for (const sample of samples)
it(`aligns right superscripts to Writer's base rectangle (${mode}, ${sample.name})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath>' +
    sample.equation + '</m:oMath></w:p></w:body></w:document>')});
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
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), sample.text);
    for (const [index, glyph] of glyphs.entries()) {
      const size = sample.name === "nested" ? [12, 7.2, 4.3, 2.6, 2.6][index]! : index ? 7.2 : 12;
      assert.ok(Math.abs(glyph.fontSize - size) < 0.025, `${glyph.unicode}: ${glyph.fontSize}pt`);
      const expected = sample.offsets[index];
      if (expected === undefined) continue; // Subscript placement has its own regression suite.
      const offset = glyph.baselineY - glyphs[0]!.baselineY;
      // One PDF twip permits the independent font/device quantization gap.
      assert.ok(Math.abs(offset - expected) < 0.06, `${glyph.unicode} baseline: ${offset}, expected ${expected}`);
    }
    assert.equal(paths.length, sample.name === "fraction" ? 1 : 0);
    if (sample.name === "fraction") {
      assert.ok(Math.abs(glyphs[1]!.baselineY - glyphs[2]!.baselineY - 9.05) < 0.01, "fraction operand spacing is preserved");
      const rule = paths[0]!;
      assert.ok(Math.abs(rule.strokeWidth - 0.36) < 0.001);
      for (const point of rule.segments) if (point.kind === "move" || point.kind === "line") {
        assert.ok(Math.abs(point.y - glyphs[0]!.baselineY - 12.125) < 0.06, "rule moves with the fraction");
      }
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
