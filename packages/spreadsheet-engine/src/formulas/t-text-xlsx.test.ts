import { read, utils, write } from "@e965/xlsx";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves T results as empty text with live formulas, typed caches and unchanged constants", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Excel T returns empty text for nontext input, as independently cached in
  // IronCalc cbb40012, xlsx/tests/calc_tests/TEXT/T_VALUE_VALUETOTEXT.xlsx.
  const cases = [
    ["T(A1)", "s", ""], ["T(A2)", "s", ""],
    ["TYPE(T(A1))", "n", 2], ["TYPE(T(A2))", "n", 2],
    ["ISTEXT(T(A1))", "b", true], ["ISTEXT(T(A2))", "b", true],
    ["ISBLANK(T(A1))", "b", false], ["ISBLANK(T(A2))", "b", false],
    ['T("hello")', "s", "hello"], ["T(1/0)", "e", 7],
    ["TYPE(B1)", "n", 2], ["ISTEXT(B2)", "b", true], ["ISBLANK(B1)", "b", false]
  ] as const;
  const sheet = utils.aoa_to_sheet([[12], [true], ["unchanged"], [false]]);
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(original);
  const after = read(output).Sheets.Checks!;
  for (const [row, [f, t, v]] of cases.entries()) {
    expect(after[`B${row + 1}`]).toMatchObject({ f, t, v });
  }
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const address of ["B1", "B2"]) {
    const cell = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === address))!;
    expect(cell.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "str" }));
    expect(cell.children.find(node => node.localName === "v")!.text).toBe("");
  }
  const restored = await readXlsx(output, context);
  for (const cell of calculated.sheets[0]!.cells) {
    expect(restored.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ value: cell.value, ...(cell.formula ? { formula: cell.formula, cachedResult: cell.value, formulaDirty: false } : {}) });
  }
  for (const cell of original.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(calculated.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!.value).toEqual(cell.value);
  }
  expect(recalculateWorkbook(restored, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(restored.sheets[0]!.cells.map(cell => cell.value));
});
