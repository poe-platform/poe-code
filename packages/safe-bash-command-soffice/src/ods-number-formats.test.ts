import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// Reduced from a LibreOffice ODS export of XLSX cells with percent, currency,
// parenthesized negatives and fractions. Definitions span both XML parts.
for (const route of ["buffered", "shell"] as const) it(`preserves ODS number formats in XLSX (${route})`, async () => {
  const source = await readFile(new URL("./fixtures/number-formats.ods", import.meta.url));
  const files = new Map<string, Uint8Array>([["/formats.ods", source]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "xlsx", "/formats.ods"];
  const signal = new AbortController().signal;
  await writeFuseFile(fs, "/formats.ods", source);
  const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  const output = route === "buffered" ? files.get("/formats.xlsx")! : await readFuseFile(fs, "/formats.xlsx");
  const engine = createEngine({ formats: [xlsxFormat] });
  try {
    const book = await engine.readWorkbook({ kind: "stream", filename: "formats.xlsx", source: [output] }, {}, { signal });
    const cells = book.sheets[0]!.cells.filter(cell => cell.column === 1 && cell.row > 0);
    assert.deepEqual(cells.map(cell => ({ ...cell.value })), [.256, .256, 1234.5, -1234.5, .5].map(value => ({ kind: "number", value })));
    assert.deepEqual(cells.map(cell => cell.format), ['0%', '0.00%', '"$"#,##0.00', '[>=0]#,##0.00;"("#,##0.00")"', '# ?/?']);
    const context = { signal, own() {}, limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };
    assert.deepEqual(await Promise.all(cells.map(cell => renderCellText(cell, book, context, "preserve"))),
      ['26%', '25.60%', '$1,234.50', '(1,234.50)', '1/2 ']);
  } finally { await engine.dispose(); }
});

// LibreOffice core sc/qa/unit/data/ods/testNumberFormats.ods at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
// SHA256: 273b6bc445378059263288ec4c7b080815bc8f2bf865c0e56df4550a8bca9c41
it("exports LibreOffice fraction and scientific formats with quoted literals to CSV", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", await readFile(new URL("./fixtures/libreoffice-number-formats.ods", import.meta.url)));
  await mkdirFusePath(fs, "/out", { recursive: true });
  const args = ["--headless", "--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,0", "--outdir", "/out", "/input.ods"];
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  const csv = XLSX.read(await readFuseFile(fs, "/out/input.csv"), { type: "array", raw: true });
  const sheet = csv.Sheets[csv.SheetNames[0]!]!;
  assert.equal(sheet.H3!.v, "format=000 1/8");
  assert.equal(sheet.N3!.v, "format=1.235E-01");
});
