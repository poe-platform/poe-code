import { readFileSync } from "node:fs";
import { Volume } from "memfs";
import { expect, it } from "vitest";
import { createEngine, readXlsx, runCommand } from "./index.js";

it("preserves imported monetary text and reconciliation totals through --recalc", async () => {
  const input = readFileSync(new URL("../../safe-bash-rust/src/commands/spreadsheet/fixtures/monetary-text.xlsx", import.meta.url));
  const volume = Volume.fromJSON({ "/input.xlsx": input });
  const environment = { env: {}, locale: "C", timezone: "UTC" };
  const limits = { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 10000, workbookWork: 100000 };
  const engine = createEngine({ codecs: [], environment, limits, filesystem: {
    async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
    async write(uri, bytes) { volume.writeFileSync(uri, bytes); }
  } });
  const operation = { signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} } };
  try {
    expect((await runCommand(["--recalc", "/input.xlsx", "/saved.xlsx"], engine, operation)).exitCode).toBe(0);
    const book = await readXlsx(new Uint8Array(volume.readFileSync("/saved.xlsx") as Uint8Array),
      { ...operation, environment, limits, own() {} });
    const report = book.sheets.find(sheet => sheet.name === "Report")!;
    expect([0, 1, 2].map(row => report.cells.find(cell => cell.row === row && cell.column === 1)?.value))
      .toEqual([1285, 1250, 35].map(value => ({ kind: "number", value })));
    expect(book.sheets.find(sheet => sheet.name === "Invoices")!.cells.find(cell => cell.row === 0 && cell.column === 1)?.value)
      .toEqual({ kind: "string", value: "$1250" });
    expect(volume.readFileSync("/input.xlsx")).toEqual(input);
  } finally { await engine.dispose(); }
});
