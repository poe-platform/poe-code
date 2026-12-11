import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// ENGINEERING/COMPLEXs.xlsx, Sheet1!D6/I6/D12/I12/D22/I22 store text 5, -12, and 0.
it.each([
  ['COMPLEX(5,0)', "string", "5"],
  ['COMPLEX(-12,0)', "string", "-12"],
  ['COMPLEX(0,0)', "string", "0"],
  ['COMPLEX(-0,-0,"j")', "string", "0"],
  ['COMPLEX(1.25,0,"j")', "string", "1.25"],
  ['IMCONJUGATE(5)', "string", "5"],
  ['IMCONJUGATE("-12")', "string", "-12"],
  ['IMCONJUGATE("0")', "string", "0"],
  ['IMSUM("5+2i","-2i")', "string", "5"],
  ['IMSUB("5+2j","5+2j")', "string", "0"],
  ['IMPRODUCT("i","i")', "string", "-1"],
  ['IMDIV("5+2i","5+2i")', "string", "1"],
  ['IMPOWER("i",2)', "string", "-1"],
  ['IMSQRT("4")', "string", "2"],
  ['IMEXP("0")', "string", "1"],
  ['IMLN("1")', "string", "0"],
  ['IMLOG10("1")', "string", "0"],
  ['IMLOG2("1")', "string", "0"],
  ['IMSIN("0")', "string", "0"],
  ['IMCOS("0")', "string", "1"],
  ['IMTAN("0")', "string", "0"],
  ['IMSEC("0")', "string", "1"],
  ['IMSINH("0")', "string", "0"],
  ['IMCOSH("0")', "string", "1"],
  ['COMPLEX(5,2)', "string", "5+2i"],
  ['IMCONJUGATE("5+2j")', "string", "5-2j"],
  ['COMPLEX(0,1)', "string", "i"],
  ['COMPLEX(0,-1,"j")', "string", "-j"],
  ['IMABS("3+4i")', "number", 5],
  ['IMREAL("5")', "number", 5],
  ['IMAGINARY("5")', "number", 0],
  ['IMARGUMENT("5")', "number", 0],
  ['IMDIV("5",0)', "error", "#DIV/0!"],
  ['IMCONJUGATE("invalid")', "error", "#NUM!"],
  ['IMEXP("1000")', "error", "#NUM!"],
  ['COMPLEX(5,0,"k")', "error", "#VALUE!"]
] as const)("preserves the result type of %s", (expression, kind, value) => {
  const formula = `=${expression}`;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } },
    { row: 0, column: 1, formula: "=TYPE(A1)", value: { kind: "blank" } },
    { row: 0, column: 2, formula: "=ISTEXT(A1)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind, value },
    { kind: "number", value: kind === "string" ? 2 : kind === "number" ? 1 : 16 },
    { kind: "boolean", value: kind === "string" }
  ]);
  expect(book.sheets[0]!.cells[0]!.formula).toBe(formula);
});

it("recalculates uncached complex formulas and saves text caches without changing formulas or inputs", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/complex-real-results.xlsx", import.meta.url)), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(8);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const cell of book.sheets[0]!.cells) {
    const expected = !cell.formula ? cell.value : cell.column === 4 ? { kind: "number", value: 2 }
      : cell.column === 5 ? { kind: "boolean", value: true }
      : { kind: "string", value: cell.row === 1 ? "5" : cell.column === 2 ? "5+2i" : "5-2i" };
    expect(calculated.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column))
      .toMatchObject({ value: expected });
    expect(saved.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column))
      .toMatchObject({ value: expected, ...(cell.formula ? { formula: cell.formula, cachedResult: expected, formulaDirty: false } : {}) });
    if (!cell.formula) continue;
    const address = `${String.fromCharCode(65 + cell.column)}${cell.row + 1}`;
    const xml = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === address))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toUpperCase()).toBe(cell.formula.slice(1).toUpperCase());
    const cache = xml.children.find(node => node.localName === "v")!.text;
    expect(cache).toBe(expected.kind === "boolean" ? "1" : String("value" in expected ? expected.value : ""));
    if (expected.kind === "string") {
      expect(xml.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "str" }));
    }
  }
});
