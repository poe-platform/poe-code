import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

// PDFium testing/resources/hebrew_mirrored.pdf at a84323421e94f484faca52dd9d027934eba42ab8.
// Native Poppler 26.08.0 word unions, avoiding its separate Hebrew word splitting.
const cases = [
  { name: "original", matrix: undefined, bounds: [40.028, 147.172, 50, 163.516] },
  { name: "identity", matrix: "1 0 0 1", bounds: [50, 147.172, 59.972, 163.516] },
  { name: "half turn", matrix: "-1 0 0 -1", bounds: [40.028, 156.484, 50, 172.828] },
  { name: "vertical reflection", matrix: "1 0 0 -1", bounds: [50, 147.172, 59.972, 163.516] },
  { name: "scaled reflection", matrix: "-2 0 0 3", bounds: [30.056, 121.516, 50, 170.548] },
  { name: "quarter turn reflection", matrix: "0 -1 -1 0", bounds: [37.172, 160, 53.516, 169.972] }
];
for (const mode of ["-bbox", "-bbox-layout"]) for (const control of cases) {
  test(`${mode} respects ${control.name} through command and both SDK routes`, async () => {
    let input: Uint8Array = new Uint8Array(await readFile(new URL("./fixtures/hebrew-mirrored.pdf", import.meta.url)));
    if (control.matrix) {
      const document = PdfDocument.load(input);
      document.getPage(0).setRawContentStream(`BT /F1 12 Tf ${control.matrix} 50 40 Tm [<01>5<05>] TJ ET`);
      input = document.save();
    }
    const original = input.slice();
    const args = [mode, "input.pdf", "-"];
    const sync = extractPdfToTextBytes(input, [mode]);
    const asyncResult = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", input);
    const carrier = createCommandArguments(args), chunks: Uint8Array[] = [];
    const command = await createPdftotextCommand().execute({
      command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    for (const result of [sync, asyncResult, command]) assert.equal(result.exitCode, 0);
    for (const output of [sync.output, asyncResult.output, Buffer.concat(chunks).toString()]) {
      const boxes = output.split("\n").map(line => line.trim()).filter(line => line.startsWith("<word "))
        .map(line => line.split('"').filter((_, index) => index % 2 === 1).map(Number));
      if (!control.matrix) assert.deepEqual(boxes.filter(box => box[1]! < 100), [[150, 27.172, 178.092, 43.516]]);
      const lower = boxes.filter(box => box[1]! > 100);
      assert.ok(lower.length > 0);
      const union = [Math.min(...lower.map(b => b[0]!)), Math.min(...lower.map(b => b[1]!)),
        Math.max(...lower.map(b => b[2]!)), Math.max(...lower.map(b => b[3]!))];
      union.forEach((value, index) => assert.ok(Math.abs(value - control.bounds[index]!) < 0.000001,
        `${control.name}: ${union} != ${control.bounds}`));
    }
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
