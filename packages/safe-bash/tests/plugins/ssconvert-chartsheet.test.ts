import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/commands.js";
import { defaultSsconvertLimits } from "../../src/commands/ssconvert/core.js";
import { xlsxFormat } from "../../src/commands/ssconvert/formats/xlsx.js";

const input = new Uint8Array(await readFile(new URL(
  "../../../safe-bash-command-ssconvert/src/fixtures/xlsx-ast/receipts-chartsheet.xlsx", import.meta.url
)));

for (const exportType of ["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"]) {
  for (const destination of ["new", "existing", "input"]) {
    test(`bundled ssconvert retains chart sheets in ${exportType} with ${destination} output`, async t => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat] }));
      t.after(async () => { await shell.dispose(); await fs.destroy(); });
      await writeFuseFile(fs, "/input.xlsx", input);
      if (destination === "existing") await writeFuseFile(fs, "/saved.xlsx", new TextEncoder().encode("existing workbook"));
      const output = destination === "input" ? "/input.xlsx" : "/saved.xlsx";
      const result = await shell.exec(`ssconvert --export-type ${exportType} /input.xlsx ${output}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      const reader = xlsxFormat.services.find(service => service.direction === "read");
      assert.ok(reader?.direction === "read" && reader.read);
      const context = { signal: t.signal, own() {}, limits: defaultSsconvertLimits,
        environment: { env: {}, locale: "C", timezone: "UTC" } };
      const original = await reader.read(input, context);
      const saved = await reader.read(await readFuseFile(fs, output), context);
      assert.deepEqual(saved.sheets.map(sheet => sheet.name), ["Receipts", "Management report"]);
      assert.deepEqual(saved.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })),
        original.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })));
      const chart = saved.sheets[1]!.unsupportedRecords?.find(record => record.kind === "chart-sheet");
      assert.ok(chart);
      assert.equal(chart.disposition, "retained");
      assert.deepEqual(chart.data,
        original.sheets[1]!.unsupportedRecords?.find(record => record.kind === "chart-sheet")?.data);
      if (destination !== "input") assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
    });
  }
}

for (const limit of ["inputBytes", "outputBytes", "operations"] as const) {
  test(`bundled ssconvert preserves chart-sheet files when ${limit} is exceeded`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat], limits: { [limit]: limit === "operations" ? 0 : 1 } }));
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const existing = new TextEncoder().encode("existing workbook");
    await writeFuseFile(fs, "/input.xlsx", input);
    await writeFuseFile(fs, "/saved.xlsx", existing);
    const result = await shell.exec("ssconvert --recalc --export-type Gnumeric_Excel:xlsx /input.xlsx /saved.xlsx");
    assert.notEqual(result.exitCode, 0);
    assert.notEqual(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
    assert.deepEqual(await readFuseFile(fs, "/saved.xlsx"), existing);
  });
}
