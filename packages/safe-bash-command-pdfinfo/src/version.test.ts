import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosName, cosString, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

for (const [header, catalog, expected] of [
  ["1.4", "1.7", "1.7"],
  ["1.7", "1.4", "1.7"],
  ["1.7", "2.0", "2.0"],
  ["2.0", "1.7", "2.0"],
  ["1.4", "1.4", "1.4"],
  ["1.4", undefined, "1.4"],
  ["1.4", "invalid", "1.4"],
  ["1.4", "1.7extra", "1.4"],
] as const) {
  for (const mode of ["name", "reference", "string"] as const) {
    it(`reports header ${header}, catalog ${String(catalog)} (${mode}) consistently`, async () => {
      const doc = PdfDocument.create(); doc.addPage();
      if (catalog !== undefined) {
        const value = mode === "string" ? cosString(catalog) : cosName(catalog);
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Version", mode === "reference" ? doc.cos.allocateObject(value) : value);
      }
      doc.setVersion(header);
      const bytes = doc.save();
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
      let stdout = "", stderr = "";
      const result = await createPdfinfoCommand().execute({
        command: "pdfinfo", args: ["in.pdf"], cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      for (const output of [{ ...result, stdout, stderr }, inspectPdfBytes(bytes),
        await runPdfinfoCli(["in.pdf"], new Map([["in.pdf", bytes]]))]) {
        assert.equal(output.exitCode, 0, output.stderr);
        assert.equal(output.stderr, "");
        assert.ok(output.stdout.includes(`PDF version:     ${mode === "string" ? header : expected}\n`), output.stdout);
      }
    });
  }
}
