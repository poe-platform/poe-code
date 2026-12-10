import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

function citationPdf(lowered: boolean): Uint8Array {
  const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
  // Word/Quartz body: 0.24 * 50pt; citation: 0.24 * 33pt, raised 5.52pt.
  page.drawText("above", { x: 376, y: 603.54, size: 12 });
  page.drawText("land.", { x: 376, y: 589.74, size: 12 });
  page.drawText("1", { x: 400.68, y: lowered ? 589.26 : 595.26, size: 7.92 });
  page.drawText("While", { x: 407, y: 589.74, size: 12 });
  page.drawText("below", { x: 376, y: 575.94, size: 12 });
  // Actual footnote geometry: 0.24 * 27pt above 0.24 * 41pt text.
  page.drawText("2", { x: 72.12, y: 147.66, size: 6.48 });
  page.drawText("Note", { x: 77.88, y: 143.1, size: 9.84 });
  page.drawText("Column", { x: 300, y: 143.1, size: 9.84 });
  page.drawText("next", { x: 77.88, y: 131.58, size: 9.84 });
  page.drawText("right", { x: 300, y: 131.58, size: 9.84 });
  // Page 7 footnote 14 overlaps the following M by 0.12pt: no horizontal gap.
  page.drawText("1", { x: 72.12, y: 124.86, size: 6.48 });
  page.drawText("4", { x: 75.48, y: 124.86, size: 6.48 });
  page.drawText("Many states", { x: 78.6, y: 120.3, size: 9.84 });
  return doc.save();
}

for (const api of ["buffered", "retained"]) {
  test(`${api} keeps Word/Quartz citations attached with raised and lowered markers`, async () => {
    const outputs: string[] = [];
    for (const input of [citationPdf(false), citationPdf(true)]) {
      const args = ["-layout", "/input.pdf", "-"];
      if (api === "buffered") {
        const result = await runPdftotextCli(args, new Map([["/input.pdf", input]]));
        assert.equal(result.exitCode, 0, result.stderr);
        outputs.push(result.output);
      } else {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
        const argumentValues = createCommandArguments(args), chunks: Uint8Array[] = [];
        const result = await createPdftotextCommand().execute({
          command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        });
        assert.equal(result.exitCode, 0);
        outputs.push(Buffer.concat(chunks).toString());
      }
    }
    for (const output of outputs) {
      const lines = output.split("\n").map(line => line.trim());
      assert.ok(lines.includes("land.1 While"), output);
      assert.equal(lines.filter(line => line.includes("above")).length, 1);
      assert.ok(lines.includes("above"), output);
      assert.ok(lines.includes("below"), output);
      assert.ok(lines.includes("14 Many states"), output);
      assert.ok(lines.some(line => line.startsWith("2 Note") && line.endsWith("Column")), output);
      assert.ok(lines.some(line => line.startsWith("next") && line.endsWith("right")), output);
    }
    assert.equal(outputs[0], outputs[1]);
  });
}
