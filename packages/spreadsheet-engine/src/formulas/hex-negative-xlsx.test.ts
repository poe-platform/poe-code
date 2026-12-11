import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel documents the signed lower bounds and ten-digit negative outputs:
// https://support.microsoft.com/en-us/excel/functions/hex2bin-function
// https://support.microsoft.com/en-us/excel/functions/hex2oct-function
it.each(["2006", "2008"] as const)("roundtrips signed hexadecimal conversions in XLSX %s", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["FFFFFFFFFF", "HEX2BIN", "1111111111"],
    ["FFFFFFFE00", "HEX2BIN", "1000000000"],
    ["FFFFFFFFFF", "HEX2OCT", "7777777777"],
    ["FFE0000000", "HEX2OCT", "4000000000"],
    ["FFFFFFFFFF", "HEX2DEC", -1],
    ["FF", "HEX2BIN", "11111111"],
    ["1FF", "HEX2BIN", "111111111"],
    ["1FFFFFFF", "HEX2OCT", "3777777777"],
    ["FFFFFFFDFF", "HEX2BIN", "#NUM!"],
    ["FFDFFFFFFF", "HEX2OCT", "#NUM!"],
    ["200", "HEX2BIN", "#NUM!"],
    ["20000000", "HEX2OCT", "#NUM!"]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([input]) => [input]));
  cases.forEach(([, name], row) => { sheet[`B${row + 1}`] = { t: "n", f: `${name}(A${row + 1})` }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(before);
    for (const [row, [, , expected]] of cases.entries()) {
      expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value).toEqual({
        kind: typeof expected === "number" ? "number" : expected === "#NUM!" ? "error" : "string", value: expected
      });
    }
    const bytes = await createXlsxWriter(version)(calculated, [], context);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [input, name, expected]] of cases.entries()) {
      expect(saved[`A${row + 1}`]).toMatchObject({ t: "s", v: input });
      expect(saved[`B${row + 1}`]).toMatchObject({
        f: `${name}(A${row + 1})`,
        ...(typeof expected === "number" ? { t: "n", v: expected }
          : expected === "#NUM!" ? { t: "e", w: expected } : { t: "s", v: expected })
      });
    }
    book = await readXlsx(bytes, context);
  }
});
