import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

// Expected labels follow Poppler's ideal ISO dimensions and longer-side tolerance.
for (const [width, height, label] of [
  [2383.94, 3370.39, " (A0)"],
  [1683.78, 2383.94, " (A1)"],
  [1190.55, 1683.78, " (A2)"],
  [841.89, 1190.55, " (A3)"],
  [595.28, 841.89, " (A4)"],
  [419.53, 595.28, ""],
  [297.64, 419.53, ""],
  [421.37, 595.91, " (A5)"],
  [297.96, 421.37, " (A6)"],
  [598, 842, " (A4)"],
  [594, 840, ""],
  [612, 792, " (letter)"],
  [612.99, 792.99, " (letter)"],
  [613, 792, ""],
] as const) {
  for (const [w, h] of [[width, height], [height, width]] as const) {
    for (const flags of [[], ["-box", "-l", "1"]]) {
      it(`matches Poppler's paper label for ${w} x ${h} with ${flags.join(" ") || "default flags"}`, async () => {
        const doc = PdfDocument.create();
        doc.addPage([w, h]);
        const bytes = doc.save();
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        let stdout = "", stderr = "";
        const result = await createPdfinfoCommand().execute({
          command: "pdfinfo", args: [...flags, "in.pdf"], cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        const prefix = flags.length ? "Page    1 size:  " : "Page size:       ";
        const expected = `${prefix}${w} x ${h} pts${label}`;
        for (const output of [
          { ...result, stdout, stderr },
          inspectPdfBytes(bytes, flags),
          await runPdfinfoCli([...flags, "in.pdf"], new Map([["in.pdf", bytes]])),
        ]) {
          assert.equal(output.exitCode, 0);
          assert.equal(output.stderr, "");
          assert.equal(output.stdout.split("\n").find(line => line.startsWith(prefix)), expected);
        }
      });
    }
  }
}
