import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 10000 } };
const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const cases = [
  ['SMALL({1,"-1"},1)', { kind: "number", value: 1 }],
  ['LARGE({1,"2"},1)', { kind: "number", value: 1 }],
  ['COUNT({"1",2})', { kind: "number", value: 1 }],
  ['SUM({"1",2})', { kind: "number", value: 2 }],
  ['SUM({"#N/A",2})', { kind: "number", value: 2 }],
  ['TYPE(INDEX({"1","TRUE","#N/A"},1,1))', { kind: "number", value: 2 }],
  ['TYPE(INDEX({"1","TRUE","#N/A"},1,2))', { kind: "number", value: 2 }],
  ['TYPE(INDEX({"1","TRUE","#N/A"},1,3))', { kind: "number", value: 2 }],
  ['SUM("1",2)', { kind: "number", value: 3 }],
  ['SUM({1,2})', { kind: "number", value: 3 }],
  ['INDEX({"1","TRUE","#N/A"},1,1)', { kind: "string", value: "1" }],
  ['INDEX({"1","TRUE","#N/A"},1,2)', { kind: "string", value: "TRUE" }],
  ['INDEX({"1","TRUE","#N/A"},1,3)', { kind: "string", value: "#N/A" }],
  ['SUM(Global)', { kind: "number", value: 2 }],
  ['TYPE(INDEX(Local,1,2))', { kind: "number", value: 2 }]
] as const;

it.each(["2006", "2008"] as const)("preserves Excel array strings through import, recalculation and %s save/reload", async edition => {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  // Native XLSX XML, with no cached results or private formula annotations.
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets><definedNames><definedName name="Global">{"1",2}</definedName><definedName name="Local" localSheetId="0">{"1","TRUE","#N/A"}</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData>${cases.map(([formula], i) => `<row r="${i + 1}"><c r="A${i + 1}"><f>${formula}</f></c></row>`).join("")}<row r="20"><c r="A20"><f t="shared" si="0" ref="A20:A21">SUM({"1",2})+B20</f></c><c r="B20"><v>10</v></c></row><row r="21"><c r="A21"><f t="shared" si="0"/></c><c r="B21"><v>20</v></c></row><row r="23"><c r="A23"><f t="array" ref="A23:C23">{"1","TRUE","#N/A"}</f></c></row></sheetData></worksheet>`
  };
  const zip = createZipCodec(), entries = [];
  for (const [name, text] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(text),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal));
  const bytes = await zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
  const originalBytes = bytes.slice();
  const imported = await readXlsx(bytes, context), before = structuredClone(imported);
  const calculated = recalculateWorkbook(imported, context, true);
  expect(imported).toEqual(before);
  expect(bytes).toEqual(originalBytes);
  const saved = await createXlsxWriter(edition)(calculated, [], context);
  const reloaded = await readXlsx(saved, context);
  for (const book of [calculated, reloaded, recalculateWorkbook(reloaded, context, true)]) {
    const sheet = book.sheets[0]!;
    for (const [row, [, expected]] of cases.entries()) {
      const cell = sheet.cells.find(cell => cell.row === row && cell.column === 0)!;
      expect(cell.value, cases[row]![0]).toEqual(expected);
      expect(cell.formula).toBe(before.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)!.formula);
      expect(cell.arrayStringLiterals).toBe(true);
    }
    for (const [row, expected] of [[19, 12], [20, 22]] as const) {
      const cell = sheet.cells.find(cell => cell.row === row && cell.column === 0)!;
      expect(cell.value).toEqual({ kind: "number", value: expected });
      expect(cell.formula).toContain(`B${row + 1}`);
      expect(cell.arrayStringLiterals).toBe(true);
      expect(sheet.cells.find(cell => cell.row === row && cell.column === 1)!.value).toEqual({ kind: "number", value: expected - 2 });
    }
    for (const [column, value] of ["1", "TRUE", "#N/A"].entries()) {
      expect(sheet.cells.find(cell => cell.row === 22 && cell.column === column)!.value).toEqual({ kind: "string", value });
    }
    expect(sheet.formulaGroups?.find(group => group.kind === "array")).toMatchObject({ expression: '={"1","TRUE","#N/A"}', arrayStringLiterals: true });
    for (const name of ["Global", "Local"]) expect(book.names?.find(item => item.name === name)).toMatchObject({
      expression: before.names!.find(item => item.name === name)!.expression, arrayStringLiterals: true
    });
  }
  expect(imported.sheets[0]!.formulaGroups?.find(group => group.kind === "shared")).toMatchObject({ arrayStringLiterals: true });
});
