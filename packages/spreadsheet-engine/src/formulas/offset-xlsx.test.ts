import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("round trips live OFFSET formulas with Excel zero-dimension errors and native controls", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["OFFSET(A1,0,0,2,0)", "e", 23], // #REF!
    ["OFFSET(A1,0,0,0,1)", "e", 23],
    ["SUM(OFFSET(A1,0,0,2,0))", "e", 23],
    ["SUM(OFFSET(A1,0,0,0,1))", "e", 23],
    ["ERROR.TYPE(OFFSET(A1,0,0,2,0))", "n", 4],
    ["ERROR.TYPE(OFFSET(A1,0,0,0,1))", "n", 4],
    ["ERROR.TYPE(SUM(OFFSET(A1,0,0,2,0)))", "n", 4],
    ["ERROR.TYPE(SUM(OFFSET(A1,0,0,0,1)))", "n", 4],
    ["SUM(OFFSET(A1,0,0,2,1))", "n", 30],
    ["SUM(OFFSET(A1,0,0,-1,1))", "e", 15], // #VALUE!
    ["SUM(OFFSET(A1,0,0,2,-1))", "e", 15],
    ["ERROR.TYPE(B3)", "n", 4],
    ["SUM(_xlfngnumeric.OFFSET(A1,0,0,2,0))", "e", 15],
    ["SUM(_xlfngnumeric.OFFSET(A1,0,0,0,1))", "e", 15],
    ["SUM(OFFSET(A1,0,0,A3,A4))", "e", 23]
  ] as const;
  const sheet = utils.aoa_to_sheet([[10], [20], [2], [0]]);
  for (const [row, [formula]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) {
      const native = f.includes("_xlfngnumeric.OFFSET");
      expect(saved[`B${row + 1}`]).toMatchObject({
        f: f.replace("_xlfngnumeric.OFFSET", "OFFSET"), t, v: native && pass > 0 ? 23 : v
      });
    }
    for (const address of ["A1", "A2", "A3", "A4"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
  }
});
