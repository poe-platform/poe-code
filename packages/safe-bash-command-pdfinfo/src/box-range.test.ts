import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

const doc = PdfDocument.create();
const first = doc.addPage([595, 842]);
dictSet(first.pageDict, "CropBox", cosArray([10, 20, 500, 700].map(value => cosNumber(value))));
dictSet(first.pageDict, "TrimBox", cosArray([20, 30, 490, 690].map(value => cosNumber(value))));
const second = doc.addPage([612, 792]);
dictSet(second.pageDict, "ArtBox", cosArray([50, 50, 300, 300].map(value => cosNumber(value))));
const bytes = doc.save();

const firstGeometry = ["Page    1 size:  490 x 680 pts", "Page    1 rot:   0"];
const secondGeometry = ["Page    2 size:  612 x 792 pts (letter)", "Page    2 rot:   0"];
const firstBoxes = [
  "Page    1 MediaBox:      0.00     0.00   595.00   842.00",
  "Page    1 CropBox:      10.00    20.00   500.00   700.00",
  "Page    1 BleedBox:     10.00    20.00   500.00   700.00",
  "Page    1 TrimBox:      20.00    30.00   490.00   690.00",
  "Page    1 ArtBox:       10.00    20.00   500.00   700.00",
];
const secondBoxes = [
  "Page    2 MediaBox:      0.00     0.00   612.00   792.00",
  "Page    2 CropBox:       0.00     0.00   612.00   792.00",
  "Page    2 BleedBox:      0.00     0.00   612.00   792.00",
  "Page    2 TrimBox:       0.00     0.00   612.00   792.00",
  "Page    2 ArtBox:       50.00    50.00   300.00   300.00",
];
const defaultLines = [
  "Page size:       490 x 680 pts",
  "Page rot:        0",
  "MediaBox:            0.00     0.00   595.00   842.00",
  "CropBox:            10.00    20.00   500.00   700.00",
  "BleedBox:           10.00    20.00   500.00   700.00",
  "TrimBox:            20.00    30.00   490.00   690.00",
  "ArtBox:             10.00    20.00   500.00   700.00",
];

for (const { args, lines } of [
  { args: ["-box", "-f", "1", "-l", "2"], lines: [...firstGeometry, ...secondGeometry, ...firstBoxes, ...secondBoxes] },
  { args: ["-box", "-f", "2", "-l", "2"], lines: [...secondGeometry, ...secondBoxes] },
  { args: ["-box", "-l", "1"], lines: [...firstGeometry, ...firstBoxes] },
  { args: ["-box"], lines: defaultLines },
  { args: ["-f", "1", "-l", "2"], lines: [...firstGeometry, ...secondGeometry] },
]) {
  for (const retained of [false, true]) {
    it(`matches Poppler page and box rows for ${args.join(" ")} (retained=${retained})`, async () => {
      let result;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        let stdout = "", stderr = "";
        const outcome = await createPdfinfoCommand().execute({
          command: "pdfinfo", args: [...args, "in.pdf"], cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        result = { exitCode: outcome.exitCode, stdout, stderr };
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), bytes);
        assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
      } else {
        result = inspectPdfBytes(bytes, args);
        assert.deepEqual(await runPdfinfoCli([...args, "in.pdf"], new Map([["in.pdf", bytes]])), result);
      }
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      const outputLines = result.stdout.split("\n");
      assert.deepEqual(outputLines.slice(outputLines.indexOf("Encrypted:       no") + 1, outputLines.indexOf(`File size:       ${bytes.length} bytes`)), lines);
    });
  }
}
