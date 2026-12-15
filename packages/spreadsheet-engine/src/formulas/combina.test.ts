import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ["=COMBINA(0,0)", 1],
  ["=COMBINA(0.0000000001,0.1)", 1],
  ["=COMBINA(FALSE,FALSE)", 1],
  ['=COMBINA("0","0")', 1],
  ["=COMBINA(4,2)", 10],
  ["=COMBINA(4,0)", 1],
  ["=COMBIN(0,0)", 1],
  ["=COMBINA(-1,0)", "#NUM!"],
  ["=COMBINA(-0.1,0)", "#NUM!"],
  ["=COMBINA(0,-0.1)", "#NUM!"],
  ["=COMBINA(0,1)", "#NUM!"],
  ['=COMBINA("invalid",0)', "#VALUE!"],
  ['=COMBINA(0,"invalid")', "#VALUE!"],
  ["=COMBINA(1/0,0)", "#DIV/0!"],
  ["=COMBINA(0,1/0)", "#DIV/0!"],
  ["=COMBINA(1e308*10,0)", "#NUM!"],
  ["=COMBINA(0)", "#N/A"],
  ["=COMBINA(0,0,0)", "#N/A"]
] as const)("evaluates combinations with repetition: %s", (formula, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof value === "number" ? "number" : "error", value
  });
});

it("saves COMBINA zero selections as numeric XLSX caches while preserving formulas and inputs", async () => {
  // IronCalc's COMBIN_COMBINA.xlsx cells D11/D17/D18/D35 independently cache 1.
  const rows = [[0, 0], [0.0000000001, 0.1], [false, false], [4, 2], [4, 0], [-1, 0]];
  const sheet = utils.aoa_to_sheet(rows);
  for (let row = 1; row <= rows.length; row++) {
    sheet[`C${row}`] = { t: "n", f: `_xlfn.COMBINA(A${row},B${row})` };
  }
  sheet.D1 = { t: "n", f: "COMBIN(A1,B1)" };
  sheet["!ref"] = "A1:D6";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  const input = write(source, { type: "buffer", bookType: "xlsx" });
  const imported = await readXlsx(input, context);
  for (const cell of imported.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(cell.value).toEqual({ kind: "blank" });
  }
  const calculated = recalculateWorkbook(imported, context, true);
  const saved = read(await createXlsxWriter("2008")(calculated, [], context), { xlfn: true }).Sheets.Checks!;
  const before = read(input, { xlfn: true }).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(saved[address]!.f, address).toBe(cell.f);
    else expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const address of ["C1", "C2", "C3", "C5", "D1"]) {
    expect(saved[address], address).toMatchObject({ t: "n", v: 1 });
  }
  expect(saved.C4).toMatchObject({ t: "n", v: 10 });
  expect(saved.C6).toMatchObject({ t: "e", v: 36 }); // #NUM!
});
