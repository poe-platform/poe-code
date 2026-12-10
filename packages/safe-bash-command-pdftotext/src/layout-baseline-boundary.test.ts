import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const equalSizeCases = [-8, -7.99, -7.5, 0, 7, 7.2, 7.2001, 7.2009, 7.2011, 7.21, 7.3, 7.5, 7.9, 7.99, 8, 10, 12, 22.8].map(delta => ({ delta, left: 16, right: 16, joined: Math.abs(delta) < 8 }));
const mixedSizeCases = [
  { left: 16, right: 8, delta: 4, joined: true },
  { left: 8, right: 16, delta: 4, joined: true },
  // Helvetica has a lower top edge than the Georgia control at this offset.
  { left: 32, right: 16, delta: 12, joined: false },
  { left: 16, right: 8, delta: 3.99, joined: true },
  { left: 16, right: 8, delta: 7.5, joined: false },
  { left: 16, right: 8, delta: 8, joined: false },
  { left: 16, right: 32, delta: 7.5, joined: true },
  { left: 32, right: 16, delta: 7.5, joined: true },
  { left: 16, right: 16, delta: 7.9999, joined: true },
  { left: 16, right: 16, delta: 8.0001, joined: false },
];
for (const { delta, left, right, joined } of [...equalSizeCases, ...mixedSizeCases]) {
  test(`layout baseline boundary matches across command and SDK paths (delta=${delta}, sizes=${left}/${right})`, async () => {
    const document = PdfDocument.create(), page = document.addPage([792, 612]);
    page.drawText("tudin line", { x: 50, y: 320.5078, size: left });
    page.drawText("tas line", { x: 533, y: 320.5078 + delta, size: right });
    const input = document.save(), original = input.slice();
    const args = ["-layout", "/input.pdf", "-"];
    const expected = (joined ? "tudin line   tas line" : delta < 0 ? "tudin line\n             tas line" : "             tas line\ntudin line") + "\n\f";
    const direct = extractPdfToTextBytes(input, args);
    const buffered = await runPdftotextCli(args, new Map([["/input.pdf", input]]));
    for (const result of [direct, buffered]) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output, expected);
    }
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
    const argumentValues = createCommandArguments(args), chunks: Uint8Array[] = [];
    const retained = await createPdftotextCommand().execute({
      command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(retained.exitCode, 0);
    assert.equal(Buffer.concat(chunks).toString(), expected);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
