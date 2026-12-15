import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("retains CHOOSE arrays, typed caches and live references after edits and XLSX saves", async () => {
  const sheet = utils.aoa_to_sheet([[1, 2, 5, 8], [2, 1, 6, 9]]);
  for (const [range, formula] of [
    ["F1:F2", "CHOOSE({1;2},5,9)"],
    ["H1:I2", "CHOOSE(A1:B2,C1:C2,D1:D2)"],
    ["K1:K2", 'CHOOSE({1;2},"left","right")'],
    ["M1:N1", "CHOOSE({1,2},TRUE,FALSE)"],
    ["P1:R1", "CHOOSE({1,2,3},5,1/0)"]
  ]) utils.sheet_set_array_formula(sheet, range!, formula!);
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" }));
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.formulaGroups).toHaveLength(5);
  for (const edited of [false, true, true]) {
    if (edited) book = setCellText(book, { sheet: book.sheets[0]!.id, startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 }, "1", context);
    const original = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, !edited);
    expect(book).toEqual(original);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes).Sheets.S!;
    for (const [address, value] of [["F1", 5], ["F2", 9], ["H1", 5], ["I1", edited ? 5 : 8], ["H2", 9], ["I2", 6]] as const)
      expect(saved[address], address).toMatchObject({ t: "n", v: value });
    expect(saved.K1).toMatchObject({ t: "s", v: "left" });
    expect(saved.K2).toMatchObject({ t: "s", v: "right" });
    expect(saved.M1).toMatchObject({ t: "b", v: true });
    expect(saved.N1).toMatchObject({ t: "b", v: false });
    expect(saved.P1).toMatchObject({ t: "n", v: 5 });
    expect(saved.Q1).toMatchObject({ t: "e", v: 7 });
    expect(saved.R1).toMatchObject({ t: "e", v: 15 });
    expect(saved.F1).toMatchObject({ f: "CHOOSE({1;2},5,9)", F: "F1:F2" });
    expect(saved.H1).toMatchObject({ f: "CHOOSE(A1:B2,C1:C2,D1:D2)", F: "H1:I2" });
    for (const address of ["A1", "A2", "B2", "C1", "C2", "D1", "D2"]) expect(saved[address]).toMatchObject(sheet[address]!);
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});
