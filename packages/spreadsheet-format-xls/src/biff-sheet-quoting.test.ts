import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { xlsFormat } from "./index.js";
import { createBiffWriter, readBiff } from "./biff.js";
import { translateBiffFormula } from "./biff-formulas.js";

const context = { limits: defaultSsconvertLimits, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
const reference = JSON.parse(readFileSync(new URL("./fixtures/quoted-apostrophe/reference.json", import.meta.url), "utf8"));
const formula = "='O\\'Brien'!A1+'North & South'!B2";

it.each(["biff8", "biff7", "dsf"])("imports native %s apostrophe references and recalculates a structured SDK update", async profile => {
  const original = readFileSync(new URL(`./fixtures/quoted-apostrophe/native-${profile}.xls`, import.meta.url));
  const engine = createEngine({ formats: [xlsFormat, csvFormat] });
  try {
    const book = await engine.readWorkbook({ kind: "stream", source: [original] }, { importType: "Gnumeric_Excel:excel" }, context);
    expect(book.sheets.map(sheet => sheet.name)).toEqual(["Report", "O'Brien", "North & South"]);
    expect(book.sheets[0]!.cells[0]!.formula).toBe(formula);
    for (const [value, csv] of [[4, reference.csv], [8, reference.updatedSource.csv]] as const) {
      const output: Uint8Array[] = [];
      await engine.convert({ input: { kind: "stream", source: [original] },
        destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } },
        importType: "Gnumeric_Excel:excel", exportType: "Gnumeric_stf:stf_csv", recalc: true,
        updates: [{ sheet: book.sheets[1]!.id, row: 0, column: 0, value: { kind: "number", value } }]
      }, context);
      expect(Buffer.concat(output).toString()).toBe(csv);
    }
  } finally { await engine.dispose(); }
});

it.each([7, 8, "dsf"] as const)("retains Gnumeric sheet references through %s export and import", async revision => {
  const book = { sheets: [
    { id: "report", name: "Report", cells: [
      { row: 0, column: 0, formula, value: { kind: "number" as const, value: -1 } },
      { row: 1, column: 0, formula: "='Quarter 1'!$B$3+1", value: { kind: "number" as const, value: -1 } },
      { row: 2, column: 0, formula: "=Plain!A1+1", value: { kind: "number" as const, value: -1 } },
      { row: 3, column: 0, formula: "=Chain!A1+1", value: { kind: "number" as const, value: -1 } }
    ] },
    { id: "apostrophe", name: "O'Brien", cells: [{ row: 0, column: 0, value: { kind: "number" as const, value: 4 } }] },
    { id: "ampersand", name: "North & South", cells: [{ row: 1, column: 1, value: { kind: "number" as const, value: 6 } }] },
    { id: "space", name: "Quarter 1", cells: [{ row: 2, column: 1, value: { kind: "number" as const, value: 7 } }] },
    { id: "plain", name: "Plain", cells: [{ row: 0, column: 0, value: { kind: "number" as const, value: 8 } }] },
    { id: "chain", name: "Chain", cells: [{ row: 0, column: 0, formula: "=Report!A1+1", value: { kind: "number" as const, value: -1 } }] }
  ] };
  const imported = await readBiff(await createBiffWriter(revision)(book, [], context), context);
  expect(imported.sheets.map(sheet => sheet.name)).toEqual(book.sheets.map(sheet => sheet.name));
  expect(imported.sheets[0]!.cells.map(cell => cell.formula)).toEqual([
    formula, "='Quarter 1'!$B$3+1", "='Plain'!A1+1", "='Chain'!A1+1"
  ]);
  const calculated = recalculateWorkbook(imported, context, true);
  expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual([10, 8, 9, 12].map(value => ({ kind: "number", value })));
});

it.each([7, 8])("decodes sheet-local names in BIFF%i using the model grammar", revision => {
  const tokens = new Uint8Array([0x23, 1, ...Array(revision === 8 ? 3 : 13).fill(0)]);
  expect(translateBiffFormula(tokens, { revision, codepage: 1252, row: 0, column: 0,
    names: ["Amount"], nameSheets: ["O'Brien"], externalSheets: [], limit: 10000
  })).toBe("='O\\'Brien'!Amount");
});
