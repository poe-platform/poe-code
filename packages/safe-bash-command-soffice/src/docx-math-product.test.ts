import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["command", "async", "sync"] as const)
for (const hidden of [false, true])
it(`matches the recorded WASM product symbol, limits and operand (${mode}, hidden=${hidden})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-product/math-product${hidden ? "-hidden" : ""}.docx`, import.meta.url)));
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
    const actual = pdf.getPage(0).evaluateDisplayList().glyphs;
    const expected = PdfDocument.load(readFileSync(new URL(`./fixtures/math-product/${hidden ? "hidden-wasm" : "wasm"}.pdf`, import.meta.url)))
      .getPage(0).evaluateDisplayList().glyphs;
    assert.equal(actual.map(g => g.unicode).join(""), hidden ? "∏i" : "∏i=13i");
    assert.ok(pdf.extractText("raw").includes("∏"), "product is selectable Unicode");
    assert.equal(actual.length, expected.length);
    const operator = actual[0]!, reference = expected[0]!;
    assert.ok(operator.fontName.includes("OpenSymbol"));
    for (const [index, glyph] of actual.entries()) {
      const target = expected[index]!;
      assert.equal(glyph.unicode, target.unicode);
      assert.ok(Math.abs(glyph.fontSize - target.fontSize) < 0.001);
      assert.ok(Math.abs(glyph.matrix[4] - operator.matrix[4] - (target.matrix[4] - reference.matrix[4])) < 0.2, `relative x: ${glyph.unicode}`);
      assert.ok(Math.abs(glyph.baselineY - operator.baselineY - (target.baselineY - reference.baselineY)) < 0.2, `relative baseline: ${glyph.unicode}`);
    }
    // Compare every outline point in the embedded glyph, independent of page placement.
    const outline = operator.outline!.segments, target = reference.outline!.segments;
    assert.equal(outline.length, target.length);
    for (const [index, point] of outline.entries()) {
      const other = target[index]!;
      assert.equal(point.kind, other.kind);
      if ("x" in point && "x" in other) {
        assert.ok(Math.abs(point.x - operator.matrix[4] - (other.x - reference.matrix[4])) < 0.01);
        assert.ok(Math.abs(point.y - operator.baselineY - (other.y - reference.baselineY)) < 0.01);
      }
    }
    assert.ok(actual.at(-1)!.bbox[0] > operator.bbox[2], "operand clears the product symbol");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
