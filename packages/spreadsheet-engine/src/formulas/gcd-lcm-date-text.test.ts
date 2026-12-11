import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/LCM_GCD.xlsx, LCM_GCD!A31:E31.
it.each([
  ["1900", 45301, 1, 317107], ["1904", 43839, 1, 306873]
] as const)("roundtrips referenced ISO-date text in the %s calendar", async (dateSystem, serial, gcd, lcm) => {
  const sheet = utils.aoa_to_sheet([[null, 7], ["8", 12], [true], [false], ["invalid"], ["2024-02-30"], ["TRUE"]]);
  sheet.A1 = { t: "s", f: '"2024-01-10"' };
  const cases = [
    ["GCD(A1,7)", "n", gcd], ["LCM(A1,7)", "n", lcm],
    ["GCD(A1,B1,C1)", "n", gcd], ["LCM(A1,B1,C1)", "n", lcm],
    [`GCD(${serial},7)`, "n", gcd], [`LCM(${serial},7)`, "n", lcm],
    ["GCD(A1:B1)", "n", gcd], ["LCM(A1:B1)", "n", lcm],
    ["GCD(A2,B2)", "n", 4], ["LCM(A2,B2)", "n", 24],
    ['GCD("8",12)', "n", 4], ['LCM("8",12)', "n", 24],
    ["_xlfngnumeric.GCD(A1,7)", "e", 15], ["_xlfngnumeric.LCM(A1,7)", "e", 15],
    // Keep unverified literal-date coercion unchanged.
    ['GCD("2024-01-10",7)', "e", 15], ['LCM("2024-01-10",7)', "e", 15],
    ...["GCD", "LCM"].flatMap(name => ["A3", "A4", "A5", "A6", "A7", "TRUE", "FALSE"].map(arg =>
      [`${name}(${arg},7)`, "e", 15] as const))
  ] as const;
  for (const [row, [f]] of cases.entries()) sheet[`D${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:D${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false })), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length + 1);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(calculated.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 0)!.value)
      .toEqual({ kind: "string", value: "2024-01-10" });
    const output = await createXlsxWriter("2008")(calculated, [], context);
    expect(book).toEqual(original);
    const saved = read(output, { xlfn: true }).Sheets.Checks!;
    expect(saved.A1).toMatchObject({ f: '"2024-01-10"', t: "s", v: "2024-01-10" });
    for (const [row, [f, t, v]] of cases.entries()) expect(saved[`D${row + 1}`], f).toMatchObject({ f, t, v });
    book = await readXlsx(output, context);
    expect(book.dateSystem).toBe(dateSystem);
  }
});

it.each(["GCD", "LCM"])("preserves native %s date-text rejection", name => {
  const book = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: '="2024-01-10"', value: { kind: "blank" as const } },
    { row: 0, column: 1, formula: `=${name}(A1,7)`, value: { kind: "blank" as const } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[1]!.value)
    .toEqual({ kind: "error", value: "#VALUE!" });
});
