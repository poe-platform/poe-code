import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/rtf-body-origin/decorations.json" with {type: "json"};

// Pristine glyphs and path geometry, with origin decisions independently
// recorded from LibreOffice WASM 24.8.8 / Matbee 2.7.2. NBSP common selections
// stay logical within one visual line; word underlines and strikes move.
// Width/segmentation residuals are preserved, not claimed as reference parity.
for (const route of ["command", "sync"] as const) for (const recorded of reference)
it(`preserves RTF paint geometry while correcting origins (${recorded.id}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/rtf-body-origin/${recorded.id}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), recorded.sha256);
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.rtf", input]]);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList(), expected = recorded.outputs[route];
    assert.equal(display.glyphs.length, expected.glyphs.length);
    for (const [index, glyph] of display.glyphs.entries()) {
      const {matrix, advanceWidth, ...paint} = expected.glyphs[index]!;
      assert.deepEqual({unicode: glyph.unicode, fontName: glyph.fontName, fontSize: glyph.fontSize, color: glyph.color}, paint);
      // The evaluator derives advanceWidth by subtracting absolute X endpoints.
      assert.ok(Math.abs(glyph.matrix[4] + glyph.advanceWidth - matrix[4]! - advanceWidth - 0.1) < 0.0001);
      glyph.matrix.forEach((value, coordinate) => assert.ok(Math.abs(value - matrix[coordinate]! - (coordinate === 4 ? 0.1 : 0)) < 0.0001));
    }
    assert.equal(display.paths.length, expected.paths.length);
    for (const [index, path] of display.paths.entries()) {
      const {segments, ...paint} = expected.paths[index]!;
      assert.deepEqual(JSON.parse(JSON.stringify({strokeColor: path.strokeColor, strokeWidth: path.strokeWidth, fillColor: path.fillColor, dashArray: path.dashArray, dashPhase: path.dashPhase})), paint);
      assert.equal(path.segments.length, segments.length);
      path.segments.forEach((segment, segmentIndex) => {
        const values = Object.entries(segments[segmentIndex]!);
        assert.deepEqual(Object.keys(segment), values.map(([key]) => key));
        for (const [key, value] of values) {
          const actual = Object.entries(segment).find(([name]) => name === key)![1];
          if ((key === "x" || key === "x1" || key === "x2") && typeof value === "number" && typeof actual === "number")
            assert.ok(Math.abs(actual - value - expected.origins[index]!) < 0.0001, `${key}: ${actual} vs ${value} + ${expected.origins[index]}`);
          else assert.deepEqual(actual, value);
        }
      });
    }
    assert.deepEqual(JSON.parse(JSON.stringify(display.annotations)), expected.annotations, "links retain logical bounds");
  } finally {await fs.destroy();}
});
