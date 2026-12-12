import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

// Recorded from the supplied LibreOffice WASM 24.8.8 PDFs (converter 2.7.2).
// Origins use page-top coordinates. The radical text matrix is 12 x 14.7pt.
for (const [name, text, x, baseline, barX, barEnd] of [
  ["root-only", "9", 97.65, 83.8, 96.6, 103.65],
  ["square-root-eight", "8", 97.55, 83.8, 96.6, 103.55],
  ["square-root-variable", "x", 98.15, 83.8, 96.6, 103.85],
  ["square-root-wide", "88", 97.6, 83.8, 96.65, 109.6],
  ["cube-root", "8", 97.55, 85, 96.6, 103.55]
] as const) it(`matches the WASM root glyph and operand placement (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-radical-bar/math-${name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.16, `${actual} != ${expected}`);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    const display = pdf.getPage(0).evaluateDisplayList();
    const radical = display.glyphs.find(g => g.unicode === "√");
    assert.ok(radical, "the root contour is an embedded symbol glyph");
    near(radical.fontSize, 12); near(radical.fontSize / radical.matrix[0], 14.7);
    near(radical.matrix[4], barX - 6.4);
    near(792 - radical.baselineY, baseline + 0.65);
    const operand = display.glyphs.filter(g => text.includes(g.unicode));
    assert.equal(operand.map(g => g.unicode).join(""), text);
    assert.ok(operand.every(g => g.fontSize === 12));
    near(operand[0]!.matrix[4], x); near(792 - operand[0]!.baselineY, baseline);
    assert.equal(display.paths.length, 1);
    const bar = display.paths[0]!;
    assert.equal(bar.strokeWidth, 0.4);
    const points = bar.segments.filter(s => s.kind === "move" || s.kind === "line");
    near(points[0]!.x, barX); near(points[1]!.x, barEnd);
    near(points[0]!.y - operand[0]!.baselineY, 10.95);
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), (name === "cube-root" ? "3" : "") + "√" + text);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
