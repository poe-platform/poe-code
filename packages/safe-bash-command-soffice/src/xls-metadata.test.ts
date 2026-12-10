import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/DateFormats.xls at
// 52401ba0d834014c098a60873f24022ee401df3f.
// SHA256: f3ac7e6f0f23e638cfeb0d34543e18f3b07cd93edd1e7a71be907c73a767310c
// Author/last author have two padding NULs; company has three.
const workbook = readFileSync(new URL("./fixtures/DateFormats.xls", import.meta.url));
const decoder = new TextDecoder();
const rows = ["US date,08/10/2007", "US date,08/10/2007", "UK date,08/10/2007", "UK date,08/10/2007", "UK date,08/10/2007"];

for (const route of ["map", "command"]) for (const format of ["csv", "pdf", "xlsx"]) {
  test(`XLS padded OLE metadata exports ${format} (${route})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.xls", workbook]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", workbook);
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
    let stderr = "";
    const result = route === "map" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "map" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
    if (format === "csv") assert.equal(decoder.decode(output), rows.join("\n") + "\n");
    else if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      const text = pdf.extractText();
      for (const value of ["US date", "UK date", "10-Aug-07", "8/10/07", "10/08/07"]) assert.ok(text.includes(value), text);
    } else {
      const restored = XLSX.read(output, { cellNF: true });
      const original = XLSX.read(workbook, { cellNF: true });
      assert.equal(restored.Props?.Author, "Administrator");
      assert.equal(restored.Props?.LastAuthor, "Administrator");
      assert.deepEqual(restored.SheetNames, ["Sheet1", "Sheet2", "Sheet3"]);
      for (let row = 1; row <= 5; row++) {
        assert.equal(restored.Sheets.Sheet1![`B${row}`].v, 39304);
        assert.equal(restored.Sheets.Sheet1![`B${row}`].z, original.Sheets.Sheet1![`B${row}`].z);
      }
    }
  });
}
