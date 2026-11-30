import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// Reduced from a LibreOffice ODS export of XLSX cells with percent, currency,
// parenthesized negatives and fractions. Definitions span both XML parts.
for (const route of ["buffered", "shell"] as const) it(`preserves ODS number formats in XLSX (${route})`, async () => {
  const source = await readFile(new URL("./fixtures/number-formats.ods", import.meta.url));
  const files = new Map<string, Uint8Array>([["/formats.ods", source]]), fs = new MemoryFileSystem();
  const args = ["--headless", "--convert-to", "xlsx", "/formats.ods"];
  const signal = new AbortController().signal;
  await fs.writeFile("/formats.ods", source);
  const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  const output = route === "buffered" ? files.get("/formats.xlsx")! : await fs.readFile("/formats.xlsx");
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
