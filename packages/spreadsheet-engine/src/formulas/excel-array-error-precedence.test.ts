import { readFile } from "node:fs/promises";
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

it.each(["excel-array-error-precedence.xlsx", "excel-error-broadcast.xlsx"])(
  "preserves typed error caches, live formulas and declared arrays from %s", async fixture => {
    const input = await readFile(new URL("./fixtures/" + fixture, import.meta.url));
    const original = read(input, { sheetStubs: true }).Sheets;
    let book = await readXlsx(input, context);
    const reduced = fixture === "excel-array-error-precedence.xlsx";
    const sheet = book.sheets[0]!.name;
    const expected = reduced ? {
      A3: { t: "e", v: 42 }, B3: { t: "e", v: 7 }, C3: { t: "e", v: 42 },
      A5: { t: "e", v: 42 }, B5: { t: "e", v: 7 }, C5: { t: "e", v: 42 },
      A7: { t: "e", v: 42 }, B7: { t: "e", v: 7 }, C7: { t: "e", v: 42 },
      A9: { t: "s", v: "1" }, B9: { t: "e", v: 7 }, C9: { t: "s", v: "3" },
      A11: { t: "e", v: 7 }
    } : Object.fromEntries([26, 29, 54].flatMap(row => ["E", "F", "G"].map(column => {
      const address = column + row, cell = original[sheet]![address]!;
      return [address, { t: cell.t, v: cell.v }];
    })));
    const staticGroups = book.sheets.map(s => s.formulaGroups?.filter(g => !("dynamic" in g && g.dynamic)).map(g => [g.expression, g.range]));
    for (let pass = 0; pass < 2; pass++) {
      const calculated = recalculateWorkbook(book, context, true);
      // Dynamic spills can shrink on scalar errors; static array extents cannot.
      expect(calculated.sheets.map(s => s.formulaGroups?.filter(g => !("dynamic" in g && g.dynamic)).map(g => [g.expression, g.range]))).toEqual(staticGroups);
      const groups = calculated.sheets.map(s => s.formulaGroups?.map(g => [g.expression, g.range]));
      const output = await createXlsxWriter("2008")(calculated, [], context);
      const saved = read(output).Sheets[sheet]!;
      for (const [address, value] of Object.entries(expected)) {
        expect(saved[address], address).toMatchObject(value);
        if (original[sheet]![address]?.F) expect(saved[address]!.F, address).toBe(original[sheet]![address]!.F);
      }
      if (reduced) for (const [address, cell] of Object.entries(original[sheet]!)) {
        if (address.startsWith("!")) continue;
        if (cell.f) expect(saved[address]!.f).toBe(cell.f);
        else if (!cell.F) expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
      }
      book = await readXlsx(output, context);
      expect(book.sheets.map(s => s.formulaGroups?.map(g => [g.expression, g.range]))).toEqual(groups);
    }
  }
);

it.each([
  ["LEFT({1,#DIV/0!,3},NA())", ["#N/A", "#DIV/0!", "#N/A"]],
  ["LEFT({1,#DIV/0!,3},{#N/A})", ["#N/A", "#DIV/0!", "#N/A"]],
  ["DATE(2020,{1,#DIV/0!,3},NA())", ["#N/A", "#DIV/0!", "#N/A"]],
  ["TEXT({1,#DIV/0!,3},NA())", ["#N/A", "#DIV/0!", "#N/A"]],
  ["LEFT({#REF!,#DIV/0!,#VALUE!},NA())", ["#REF!", "#DIV/0!", "#VALUE!"]],
  ["LEFT({1,#DIV/0!,3},{1,#REF!,#VALUE!})", ["1", "#DIV/0!", "#VALUE!"]],
  ["DATE({2020,#DIV/0!,2021},NA(),{#REF!,1,#VALUE!})", ["#N/A", "#DIV/0!", "#N/A"]],
  ["DATE({2020,#DIV/0!,2021},\"invalid\",1)", ["#VALUE!", "#DIV/0!", "#VALUE!"]],
  ["LEFT(NA(),{#DIV/0!,1,2})", ["#N/A", "#N/A", "#N/A"]],
  ["LEFT(#DIV/0!,NA())", ["#DIV/0!", "#DIV/0!", "#DIV/0!"]],
  ["IFNA(LEFT({1,#DIV/0!,3},NA()),99)", [99, "#DIV/0!", 99]],
  ["_xlfngnumeric.DATE(2020,{1,#DIV/0!,3},NA())", ["#N/A", "#N/A", "#N/A"],
    "DATE(2020,{1,#DIV/0!,3},NA())", ["#N/A", "#DIV/0!", "#N/A"]],
  ["_xlfngnumeric.TEXT({1,#DIV/0!,3},NA())", ["#N/A", "#N/A", "#N/A"]]
] as const)("selects argument errors per cell while retaining native semantics: %s", async (...[formula, expected, exported, reloaded]) => {
  const sheet = utils.aoa_to_sheet([[0]]);
  utils.sheet_set_array_formula(sheet, "A1:C1", formula);
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    expect(calculated.sheets[0]!.cells.map(c => c.value)).toEqual((pass === 0 ? expected : reloaded ?? expected).map(value => ({
      kind: typeof value === "number" ? "number" : value.startsWith("#") ? "error" : "string", value
    })));
    const output = await createXlsxWriter("2008")(calculated, [], context);
    expect(read(output).Sheets.S!.A1).toMatchObject({ f: exported ?? formula, F: "A1:C1" });
    book = await readXlsx(output, context);
  }
});
