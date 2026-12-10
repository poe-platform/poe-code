import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

for (const retained of [false, true]) for (const flags of [[], ["-layout"], ["-raw"]]) {
  for (const reversed of [false, true]) test(`coincident painted/clipping title (${retained}, ${flags}, reversed=${reversed})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage();
    page.drawText("", { x: 0, y: 0 });
    const title = (mode: number) => `q BT /F1 1 Tf ${mode} Tr 23.2793 4.31361 -4.31361 23.2793 10.89629 662.72906 Tm (Ned the Narcoleptic) Tj ET Q`;
    page.setRawContentStream([
      title(reversed ? 7 : 0),
      'BT /F1 12 Tf 1 0 0 1 20 600 Tm (Ordinary repeat) Tj ET',
      title(reversed ? 0 : 7),
      'BT /F1 12 Tf 1 0 0 1 20 570 Tm (Ordinary repeat) Tj ET',
      'BT /F1 12 Tf 3 Tr 1 0 0 1 20 540 Tm (OCR text) Tj ET',
      // Text used only as a clipping path, filled by a rectangle afterwards.
      'q BT /F1 12 Tf 7 Tr 1 0 0 1 20 510 Tm (Clipping only) Tj ET 0 0 612 792 re f Q',
    ].join('\n'));
    const input = doc.save();
    let output: string;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input.pdf', input);
      const argumentValues = createCommandArguments([...flags, '/input.pdf', '-']);
      const chunks: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: 'pdftotext', args: argumentValues.args, argumentValues, cwd: '/', env: { TMPDIR: '/scratch' }, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      output = Buffer.concat(chunks).toString();
      assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
    } else {
      const result = extractPdfToTextBytes(input, flags);
      assert.equal(result.exitCode, 0, result.stderr);
      output = result.output;
    }
    assert.equal(output.split('Ned').length - 1, flags.includes('-raw') ? 2 : 1, output);
    assert.equal(output.split('Ordinary repeat').length - 1, 2, output);
    assert.ok(output.includes('OCR text'), output);
    assert.ok(output.includes('Clipping only'), output);
  });
}
