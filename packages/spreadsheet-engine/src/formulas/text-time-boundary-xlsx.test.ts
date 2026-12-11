import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["1900", "1904"] as const)("preserves typed TEXT rounding results through XLSX in the %s date system", async dateSystem => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const last = dateSystem === "1900" ? 2958465 : 2957003;
  const january2024 = dateSystem === "1900" ? 45292 : 43830;
  // Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // rounding.xlsx under xlsx/tests/calc_tests, rows 25–38 and 42–44.
  // Elapsed expectations come from their own cached rows, not the date-limit error.
  const cases = [
    [last + 86399.4 / 86400, "h:mm:ss", "23:59:59"],
    [last + 86399.6 / 86400, "h:mm:ss", "#VALUE!"],
    [last + 86399.4 / 86400, "yyyy-mm-dd hh:mm:ss", "9999-12-31 23:59:59"],
    [last + 86399.6 / 86400, "yyyy-mm-dd hh:mm:ss", "#VALUE!"],
    [january2024 + 86399.6 / 86400, "h:mm:ss", "0:00:00"],
    [january2024 + 86399.6 / 86400, "yyyy-mm-dd hh:mm:ss", "2024-01-02 00:00:00"],
    [january2024 + 86399.4 / 86400, "yyyy-mm-dd hh:mm:ss", "2024-01-01 23:59:59"],
    [1.0833287037037038, "[h]:mm", "26:00"],
    [1.0833287037037038, "[h]:mm:ss", "26:00:00"],
    [0.0006898148148148149, "[mm]:ss", "01:00"],
    [0.0006898148148148149, "[ss]", "60"],
    [0.0006875, "[ss]", "59"],
    [45292.999995370374, "[h]:mm", "1087032:00"]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([value, format]) => [value, format]));
  // Keep the reduced reproduction's arithmetic formulas live as well.
  const formulas = [
    [`TEXT(${last}+86399.6/86400,"h:mm:ss")`, "#VALUE!"],
    [`TEXT(${last}+86399.4/86400,"h:mm:ss")`, "23:59:59"],
    [`TEXT(${last}+86399.6/86400,"yyyy-mm-dd hh:mm:ss")`, "#VALUE!"],
    [`TEXT(${january2024}+86399.6/86400,"yyyy-mm-dd hh:mm:ss")`, "2024-01-02 00:00:00"]
  ] as const;
  formulas.forEach(([formula], index) => { sheet[`D${index + 1}`] = { t: "n", f: formula }; });
  cases.forEach((_, index) => {
    const row = index + 1;
    sheet[`C${row}`] = { t: "n", f: `TEXT(A${row},B${row})` };
  });
  sheet["!ref"] = `A1:D${cases.length}`;
  const source = utils.book_new();
  source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
  utils.book_append_sheet(source, sheet, "Rounding");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(bytes).Sheets.Rounding!;
  formulas.forEach(([formula, expected], index) => {
    expect(saved[`D${index + 1}`]).toMatchObject({
      t: expected === "#VALUE!" ? "e" : "s", v: expected === "#VALUE!" ? 15 : expected, f: formula
    });
  });
  cases.forEach(([value, format, expected], index) => {
    const row = index + 1;
    expect(saved[`A${row}`]).toMatchObject({ t: "n", v: value });
    expect(saved[`B${row}`]).toMatchObject({ t: "s", v: format });
    expect(saved[`C${row}`], `${value}, ${format}`).toMatchObject({
      t: expected === "#VALUE!" ? "e" : "s",
      v: expected === "#VALUE!" ? 15 : expected,
      f: sheet[`C${row}`]!.f
    });
  });
  const reloaded = await readXlsx(bytes, context);
  expect(reloaded.dateSystem).toBe(dateSystem);
  for (const cell of calculated.sheets[0]!.cells) {
    const restored = reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(restored.value).toEqual(cell.value);
    expect(restored.formula).toBe(cell.formula);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
