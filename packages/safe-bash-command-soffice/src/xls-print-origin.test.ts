import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// Original LibreOffice workbook and its FtLbsData length-normalized control.
// Provenance is documented in biff-dropdown.test.ts and xls-column-width.test.ts.
for (const fixture of ["../../spreadsheet-format-xls/src/fixtures/pivottable_rowcolpage_field_filter.xls", "./fixtures/pivot-dates.xls"]) {
  test(`preserves leading XLS worksheet space through both APIs (${fixture})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(fixture, import.meta.url)));
    const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.xls"];
    const buffered = await runSofficeCli(args, files);
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    let stderr = "";
    const command = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(command.exitCode, 0, stderr);
    const output = files.get("/input.pdf")!;
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), output);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    const table = pdf.getPage(1).evaluateDisplayList().glyphs;
    assert.ok(table.map(glyph => glyph.unicode).join("").includes("Order ID"));
    assert.ok(table[0]!.bbox[0] > 140, "C1 retains the two leading blank columns");
    const pivot = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(pivot[0]!.baselineY < pdf.getPage(0).height - 70, "pivot retains its leading blank row");
    assert.deepEqual(await readFuseFile(fs, "/input.xls"), input);
    assert.deepEqual(files.get("/input.xls"), input);
  });
}
