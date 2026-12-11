import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const original = new Uint8Array(readFileSync(new URL("./fixtures/xlsx-ods/input.xlsx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();

for (const route of ["bytes", "file", "command"]) for (const control of [false, true]) {
  it(`exports XLSX as a typed ODS workbook (${route}, ${control ? "formulas and sheets" : "2x2 fixture"})`, async () => {
    const input = control ? await createXlsxWriter("2008")({ sheets: [
      { id: "data", name: "Data & types", cells: [
        { row: 0, column: 0, value: { kind: "number", value: 2 } },
        { row: 0, column: 1, value: { kind: "string", value: "002" } },
        { row: 1, column: 0, value: { kind: "boolean", value: true } },
        { row: 1, column: 1, value: { kind: "number", value: 3 }, formula: "A1+1", cachedResult: { kind: "number", value: 3 } }
      ] },
      { id: "totals", name: "Totals", cells: [
        { row: 2, column: 2, value: { kind: "number", value: 5 }, formula: "'Data & types'!B2+2", cachedResult: { kind: "number", value: 5 } }
      ] },
      { id: "empty", name: "Empty", cells: [] }
    ] }, [], context) : original;
    const previous = encoder.encode("existing output"), path = "/output/sheet.ods";
    const files = new Map([["/sheet.xlsx", input], [path, previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/sheet.xlsx", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, path, previous);
    const args = ["--headless", "--convert-to", control ? "ods:calc8" : "ods", "--outdir", "/output", "/sheet.xlsx"];
    let stderr = "", stdout = "";
    const streams = { stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } } };
    const result = route === "bytes" ? await runSofficeCli(args, files) : route === "file"
      ? await runSofficeFileCli(args, { filesystem: fs, ...streams })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: context.signal, stdin: toByteSource(""), ...streams });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.ok(("stdout" in result ? result.stdout : stdout).includes("using filter : calc8"));
    const output = route === "bytes" ? files.get(path)! : await readFuseFile(fs, path);
    const entries = readZipArchiveEntries(output);
    assert.equal(decoder.decode(entries.get("mimetype")), "application/vnd.oasis.opendocument.spreadsheet");
    assert.ok(entries.has("META-INF/manifest.xml"));
    assert.ok(entries.has("content.xml"));
    assert.equal(entries.has("xl/workbook.xml"), false);
    const reopened = await readOdf(output, context);
    const values = reopened.sheets.map(sheet => sheet.cells.map(cell => [cell.row, cell.column, cell.value]));
    if (control) {
      assert.deepEqual(reopened.sheets.map(sheet => sheet.name), ["Data & types", "Totals", "Empty"]);
      assert.deepEqual(values, [
        [[0, 0, { kind: "number", value: 2 }], [0, 1, { kind: "string", value: "002" }],
          [1, 0, { kind: "boolean", value: true }], [1, 1, { kind: "number", value: 3 }]],
        [[2, 2, { kind: "number", value: 5 }]], []
      ]);
      assert.equal(reopened.sheets[0]!.cells[3]!.formula, "=A1+1");
      assert.equal(reopened.sheets[1]!.cells[0]!.formula, "='Data & types'!B2+2");
    } else {
      assert.equal(reopened.sheets.length, 1);
      assert.deepEqual(values, [[
        [0, 0, { kind: "string", value: "A" }], [0, 1, { kind: "string", value: "B" }],
        [1, 0, { kind: "number", value: 1 }], [1, 1, { kind: "number", value: 2 }]
      ]]);
    }
    assert.deepEqual(route === "bytes" ? files.get("/sheet.xlsx") : await readFuseFile(fs, "/sheet.xlsx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["output", "sheet.xlsx"]);
  });
}

for (const failure of ["input limit", "output limit", "cancel", "invalid workbook"]) {
  it(`preserves XLSX and existing ODS on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = failure === "invalid workbook" ? original.slice(0, 100) : original;
    const previous = encoder.encode("existing ODS");
    await writeFuseFile(fs, "/sheet.xlsx", input);
    await writeFuseFile(fs, "/sheet.ods", previous);
    let stderr = "";
    const execution = runSofficeFileCli(["--convert-to", "ods", "/sheet.xlsx"], { filesystem: fs,
      signal: controller.signal,
      limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {},
      stdout: { async write() { if (failure === "cancel") controller.abort(new Error("cancel conversion")); } }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } } });
    if (failure === "invalid workbook") {
      assert.equal((await execution).exitCode, 1);
      assert.ok(stderr.includes("conversion failed"), stderr);
    } else await assert.rejects(execution, error => error instanceof Error && error.message.includes(
      failure === "cancel" ? "cancel conversion" : failure === "input limit" ? "Input byte limit" : "Output byte limit"));
    assert.deepEqual(await readFuseFile(fs, "/sheet.xlsx"), input);
    assert.deepEqual(await readFuseFile(fs, "/sheet.ods"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["sheet.ods", "sheet.xlsx"]);
  });
}
