import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { createBiffWriter, readBiff } from "./biff.js";
import { xlsFormat } from "./index.js";

const context = { limits: defaultSsconvertLimits, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
const reference = JSON.parse(readFileSync(new URL("./fixtures/empty-label/reference.json", import.meta.url), "utf8"));

async function convert(bytes: Uint8Array, stored: boolean) {
  const diagnostics: unknown[] = [], output: Uint8Array[] = [];
  const engine = createEngine({ formats: [xlsFormat, csvFormat],
    ...(stored ? { workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/" } } : {}) });
  try {
    const book = await engine.readWorkbook({ kind: "stream", source: [bytes] }, { importType: "Gnumeric_Excel:excel" }, context);
    await engine.convert({ input: { kind: "stream", source: [bytes] },
      destination: { kind: "stream", sink: { async write(chunk) { output.push(chunk); } } },
      importType: "Gnumeric_Excel:excel", exportType: "Gnumeric_stf:stf_csv", recalc: true,
      updates: [
        { sheet: book.sheets[0]!.id, row: 0, column: 2, formula: "=ISBLANK(A1)", value: { kind: "blank" } },
        { sheet: book.sheets[0]!.id, row: 0, column: 3, formula: "=COUNTA(A1)", value: { kind: "blank" } }
      ]
    }, { ...context, async diagnostic(diagnostic) { diagnostics.push(diagnostic); } });
    expect(diagnostics).toEqual([]);
    return Buffer.concat(output).toString();
  } finally { await engine.dispose(); }
}

it.each([false, true])("matches native BIFF7 empty LABEL calculations (stored=%s)", async stored => {
  const bytes = readFileSync(new URL("./fixtures/empty-label/native-biff7.xls", import.meta.url));
  expect(await convert(bytes, stored)).toBe(reference.csv.empty["7"]);
});

for (const revision of [7, 8, "dsf"] as const) for (const value of ["empty", "blank", "absent"] as const)
  it(`matches native ${revision} ${value} calculations and preserves cell formatting`, async () => {
    const bytes = await createBiffWriter(revision)({ sheets: [{ id: "s", name: "Sheet1", cells: [
      ...(value === "absent" ? [] : [{ row: 0, column: 0, format: "0.00",
        value: value === "empty" ? { kind: "string" as const, value: "" } : { kind: "blank" as const } }]),
      { row: 0, column: 1, value: { kind: "string", value: "Right" } }
    ] }] }, [], context);
    expect(await convert(bytes, true)).toBe(reference.csv[value === "empty" ? "empty" : "blank"][revision]);
    const cell = (await readBiff(bytes, context)).sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 0);
    if (value === "absent") expect(cell).toBeUndefined();
    else expect(cell).toMatchObject({ format: "0.00",
      value: value === "empty" && revision !== 7 ? { kind: "string", value: "" } : { kind: "blank" } });
  });
