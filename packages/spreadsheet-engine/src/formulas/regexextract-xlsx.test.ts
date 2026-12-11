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

it.each([
  ["regexextract-first.xlsx", "Checks", ["G1", "G2"], []],
  ["regexextract-all.xlsx", "Checks", ["G1"], ["H1"]],
  ["regex.xlsx", "REGEXEXTRACT", ["A2", "A4"], ["B4"]]
] as const)("recalculates %s without caches and preserves live typed arrays", async (fixture, name, first, second) => {
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const original = read(input, { xlfn: true }).Sheets[name]!;
  let book = await readXlsx(input, context);
  // The public workbook also contains unrelated REGEXTEST/REGEXREPLACE sheets.
  book = { ...book, activeSheet: book.sheets.find(sheet => sheet.name === name)!.id, sheets: book.sheets.filter(sheet => sheet.name === name) };
  for (const source of ["LonelyPlanet", "HelloWorld"]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => ({ ...cell,
      value: cell.row === 0 && cell.column === 0 ? { kind: "string" as const, value: source } : { kind: "blank" as const },
      ...(cell.formula ? { formulaDirty: true } : {})
    })) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets[name]!;
    for (const address of first) {
      expect(saved[address], address).toMatchObject({ t: "s", v: source === "LonelyPlanet" ? "Lonely" : "Hello", f: original[address]!.f!.replaceAll(", ", ",") });
      if (original[address]!.F) expect(saved[address]!.F).toBe(original[address]!.F);
    }
    for (const address of second) expect(saved[address], address).toMatchObject({ t: "s", v: source === "LonelyPlanet" ? "Planet" : "World" });
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups?.length ?? 0).toBe(fixture === "regex.xlsx" ? 2 : second.length);
  }
});

it("round trips capture groups, numeric text, no-match errors and invalid-pattern errors", async () => {
  const sheet = utils.aoa_to_sheet([["a123b456"]]);
  utils.sheet_set_array_formula(sheet, "C1:D1", '_xlfn.REGEXEXTRACT(A1,"([a-z])([0-9]+)",2)');
  sheet.C2 = { t: "n", f: '_xlfn.REGEXEXTRACT(A1,"z")' };
  sheet.C3 = { t: "n", f: '_xlfn.REGEXEXTRACT(A1,"[")' };
  sheet.C4 = { t: "n", f: 'INDEX(_xlfn.REGEXEXTRACT(A1,"([a-z])([0-9]+)",2),1,2)' };
  sheet["!ref"] = "A1:D4";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    expect(saved.C1).toMatchObject({ t: "s", v: "a", f: sheet.C1!.f, F: "C1:D1" });
    expect(saved.D1).toMatchObject({ t: "s", v: "123" });
    expect(saved.C2).toMatchObject({ t: "e", v: 42, f: sheet.C2.f });
    expect(saved.C3).toMatchObject({ t: "e", v: 15, f: sheet.C3.f });
    expect(saved.C4).toMatchObject({ t: "s", v: "123", f: sheet.C4.f });
    book = await readXlsx(bytes, context);
  }
});
