import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument, cosDict, cosName, cosArray, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";
import ocrWords from "./fixtures/nonuniform-ocr.json" with { type: "json" };

// Poppler 26.09.0 bounds; the OCR fixture is LibreOffice's
// sd/qa/unit/data/pdf/GrayscaleImageUnderInvisibleTest.pdf at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
const controls = [
  { text: "Narrow", xMin: 20, yMin: 31.384, xMax: 45.776, yMax: 42.484 },
  { text: "Normal", xMin: 20, yMin: 71.384, xMax: 58.664, yMax: 82.484 },
  { text: "Wide", xMin: 20, yMin: 111.384, xMax: 61.004, yMax: 122.484 },
  { text: "Tall", xMin: 20, yMin: 147.076, xMax: 39.332, yMax: 163.726 },
  { text: "Sheared", xMin: 250, yMin: 70.917939, xMax: 295.36, yMax: 82.618366 },
  { text: "Rotated", xMin: 141.384, yMin: 77.976, xMax: 152.484, yMax: 120 },
  { text: "Opposite", xMin: 207.516, yMin: 70, xMax: 218.616, yMax: 118.024 },
  { text: "Scaled", xMin: 307.076, yMin: 145.544, xMax: 323.726, yMax: 170 }
];
function matrixControls() {
  const doc = PdfDocument.create(), page = doc.addPage();
  dictSet(page.dict, "MediaBox", cosArray([0, 0, 400, 220].map(value => cosNumber(value))));
  dictSet(page.getResourcesDict(), "Font", cosDict({ F1: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) }));
  dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "BT /F1 1 Tf 8 0 0 12 20 180 Tm (Narrow) Tj 12 0 0 12 20 140 Tm (Normal) Tj " +
    "18 0 0 12 20 100 Tm (Wide) Tj 12 0 0 18 20 60 Tm (Tall) Tj " +
    "0 12 -12 0 150 100 Tm (Rotated) Tj 12 0 4 12 250 140 Tm (Sheared) Tj " +
    "0 -12 12 0 210 150 Tm (Opposite) Tj 0 8 -18 0 320 50 Tm (Scaled) Tj ET"
  ))));
  return doc.save();
}
for (const mode of ["-bbox", "-bbox-layout"]) for (const fixture of ["controls", "ocr"]) {
  test(`${mode} preserves native X and Y bounds with nonuniform matrices (${fixture})`, async () => {
    const input = fixture === "controls" ? matrixControls() : await readFile(new URL("./fixtures/nonuniform-ocr.pdf", import.meta.url));
    const expected = fixture === "controls" ? controls : ocrWords;
    const args = [mode, "input.pdf", "-"];
    const sdk = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    assert.equal(sdk.exitCode, 0);
    assert.equal(sdk.stderr, "");
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
    const carrier = createCommandArguments(args), stdout: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    for (const output of [sdk.output, Buffer.concat(stdout).toString()]) {
      const words = output.split("\n").map(line => line.trim()).filter(line => line.startsWith("<word "));
      assert.equal(words.length, expected.length);
      for (const word of expected) {
        const tag = `<word xMin="${word.xMin.toFixed(6)}" yMin="${word.yMin.toFixed(6)}" xMax="${word.xMax.toFixed(6)}" yMax="${word.yMax.toFixed(6)}">${word.text}</word>`;
        assert.ok(words.includes(tag), `missing native bounds: ${tag}`);
      }
    }
  });
}
