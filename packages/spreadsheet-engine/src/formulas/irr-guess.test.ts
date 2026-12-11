import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([-10, -1, -1.000001])("rejects IRR guess %s before searching for a root", guess => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Flows", cells: [
    { row: 0, column: 0, formula: `=IRR({-100;110},${guess})`, value: { kind: "blank" } },
    { row: 0, column: 1, formula: "=ERROR.TYPE(A1)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#VALUE!" }, { kind: "number", value: 3 }
  ]);
});

it.each(["", ",0.1", ",0", ",-0.5"])("preserves valid IRR guesses %s", guess => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Flows", cells: [
    { row: 0, column: 0, formula: `=IRR({-100;110}${guess})`, value: { kind: "blank" } },
    { row: 0, column: 1, formula: `=IRR({-100;90}${guess})`, value: { kind: "blank" } },
    { row: 0, column: 2, formula: `=IRR({100;110}${guess})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "number", value: expect.closeTo(.1, 10) },
    { kind: "number", value: expect.closeTo(-.1, 10) },
    { kind: "error", value: "#NUM!" }
  ]);
});

it("recalculates XLSX IRR guesses with live formulas, preserved inputs and dependent error classification", async () => {
  const sheet = utils.aoa_to_sheet([[-100, -10], [110, -1], [null, .1]]);
  const formulas = {
    C1: "IRR(A1:A2,B1)", C2: "IRR(A1:A2,B2)",
    C3: "IRR(A1:A2,B3)", C4: "IRR(A1:A2)",
    D1: "ERROR.TYPE(C1)", D2: "ERROR.TYPE(C2)",
    E1: 'IFERROR(C1,"invalid guess")'
  };
  for (const [address, formula] of Object.entries(formulas)) sheet[address] = { t: "n", f: formula };
  sheet["!ref"] = "A1:E4";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Flows");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const original = structuredClone(book);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(original);
  const saved = read(bytes).Sheets.Flows!;
  for (const [address, formula] of Object.entries(formulas)) expect(saved[address]!.f).toBe(formula);
  for (const address of ["A1", "A2", "B1", "B2", "B3"]) {
    expect(saved[address]).toMatchObject({ t: "n", v: sheet[address]!.v });
  }
  for (const address of ["C1", "C2"]) expect(saved[address]).toMatchObject({ t: "e", v: 15, w: "#VALUE!" });
  for (const address of ["C3", "C4"]) expect(saved[address]).toMatchObject({ t: "n", v: expect.closeTo(.1, 10) });
  for (const address of ["D1", "D2"]) expect(saved[address]).toMatchObject({ t: "n", v: 3 });
  expect(saved.E1).toMatchObject({ t: "s", v: "invalid guess" });
});
