import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("rejects bare text lookup tables through XLSX recalculation without rejecting cells or arrays", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Excel-saved HLOOKUP/VLOOKUP!N12:N14 qualify the scalar mismatch cases:
  // https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/HVLOOKUP.xlsx
  // LibreOffice 24.2.7.2 also qualifies the matching text-table #VALUE! case.
  const cases = [
    ['"Aranda","Nothing",1', "e", 15],
    ['"Nothing","Nothing",1,FALSE', "e", 15],
    ['"Nothing",A1,1,FALSE', "s", "Nothing"],
    ['"Nothing",{"Nothing"},1,FALSE', "s", "Nothing"],
    ['"Aranda",42,1', "e", 42],
    ['"Aranda",TRUE,1', "e", 42],
    ['1/0,"Nothing",1', "e", 7],
    ['1/0,"Nothing",1,FALSE', "e", 7]
  ] as const;
  const sheet = utils.aoa_to_sheet([["Nothing"]]);
  for (const [index, [args]] of cases.entries()) {
    const row = index + 1;
    sheet[`B${row}`] = { t: "n", f: `VLOOKUP(${args})` };
    sheet[`C${row}`] = { t: "n", f: `HLOOKUP(${args})` };
    sheet[`D${row}`] = { t: "n", f: `IFNA(B${row},"missing")` };
    sheet[`E${row}`] = { t: "n", f: `IFNA(C${row},"missing")` };
  }
  sheet["!ref"] = `A1:E${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" }));
  const book = await readXlsx(input, context);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(output).Sheets.Checks!;
  for (const [index, [, t, v]] of cases.entries()) {
    const row = index + 1;
    for (const column of ["B", "C", "D", "E"]) {
      const address = `${column}${row}`;
      const expected = (column === "D" || column === "E") && t === "e" && v === 42
        ? { t: "s", v: "missing" } : { t, v };
      expect(saved[address], address).toMatchObject({ ...expected, f: sheet[address]!.f });
    }
  }
});
