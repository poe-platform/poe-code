import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxScript, rtfSuperscript } from "./docx-font-height.js";
import cases from "./fixtures/docx-script-ascent/cases.json" with { type: "json" };

// Affected geometry comes from @matbee/libreoffice-converter 2.7.2's actual WASM
// exports. Boundary controls cover both ascent and reference-device leading rounding.
for (const mode of ["command", "sync", "async", "file"] as const) for (const sample of cases)
if (mode === "command" || mode === "sync" || ["script-baseline-boundary-times-9", "script-baseline-matrix-footnote-times-10"].includes(sample.name))
it(`preserves ${sample.name} geometry with reference-device script metrics (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-script-ascent/${sample.name}.docx`, import.meta.url)));
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  try {
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual((mode === "sync" || mode === "async") ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load((mode === "sync" || mode === "async") ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs.slice(0, sample.glyphs.length);
    assert.equal(glyphs.length, sample.glyphs.length);
    for (const [index, expected] of sample.glyphs.entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, expected.text);
      assert.equal(glyph.fontSize, expected.size);
      assert.ok(Math.abs(glyph.matrix[4]! - expected.x) < 0.002, `glyph ${index} advance`);
      assert.ok(Math.abs(page.height - glyph.baselineY - expected.y) < 0.0001, `glyph ${index} baseline: ${page.height - glyph.baselineY}, expected ${expected.y}`);
    }
  } finally { await fs.destroy(); }
});

it("retains layout height and existing RTF/custom-scale helper metrics", () => {
  assert.ok(Math.abs(rtfSuperscript(10, false, false, "Times New Roman").baselineRise - 3.85) < 0.0001);
  assert.deepEqual(rtfSuperscript(11, false, false, "Helvetica"), {size: 6.4, baselineRise: 4.45});
  for (const [size, family, painted, rise] of [
    [11.5, "Helvetica", 6.7, 4.6], [11.5, "Times New Roman", 6.7, 4.5],
    [16, "Times New Roman", 9.3, 6.4], [10.5, "Courier", 6.1, 3.7], [11.5, "Courier", 6.7, 4.1]
  ] as const) {
    const metrics = rtfSuperscript(size, false, false, family);
    assert.equal(metrics.size, painted);
    assert.ok(Math.abs(metrics.baselineRise - rise) < 0.0001);
  }
  assert.deepEqual(rtfSuperscript(11, false, false, "Helvetica", 37), {size: 4.1, baselineRise: 6.5});
  const symbol = rtfSuperscript(11, false, false, "OpenSymbol");
  assert.deepEqual(docxScript(11, "superscript", false, false, "OpenSymbol"), {...symbol, layoutSize: 6.35});
  const script = docxScript(11, "superscript");
  assert.equal(script.layoutSize, 6.35);
  assert.equal(script.size, 6.4);
  assert.ok(Math.abs(script.baselineRise - 4.35) < 0.0001);
});
