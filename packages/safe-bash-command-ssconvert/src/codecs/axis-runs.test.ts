import { expect, it } from "vitest";
import { expandAxes, type Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter } from "./xlsx.js";
import { writeGnumeric, readGnumeric } from "./gnumeric.js";
import { writePdf } from "./pdf.js";
import { pdfText } from "./pdf-text.test-support.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const book: Workbook = { sheets: [{ id: "s", name: "Data", size: { rows: 65536, columns: 256 },
  rows: [{ index: 0, repetitions: 2, sizePoints: 20 }, { index: 2, repetitions: 2, hidden: true }],
  columns: [{ index: 0, repetitions: 4, sizePoints: 42 }],
  cells: [0, 1, 2, 3, 4].map(row => ({ row, column: row % 4, value: { kind: "number", value: row + 1 } })) }] };
const expanded: Workbook = { sheets: book.sheets.map(sheet => ({ ...sheet,
  rows: [...expandAxes(sheet.rows!)], columns: [...expandAxes(sheet.columns!)] })) };

it.each(["2006", "2008"] as const)("exports repeated XLSX %s axes with the same records as individual axes", async edition => {
  const writer = createXlsxWriter(edition);
  expect(await writer(book, [], context)).toEqual(await writer(expanded, [], context));
});

it("exports Gnumeric axis counts with equivalent size and visibility on reload", async () => {
  const bytes = await writeGnumeric(book, [], context);
  expect(new TextDecoder().decode(bytes)).not.toContain('="undefined"');
  const actual = (await readGnumeric(bytes, context)).sheets[0]!;
  const expected = (await readGnumeric(await writeGnumeric(expanded, [], context), context)).sheets[0]!;
  for (const kind of ["rows", "columns"] as const) {
    expect(actual[kind]?.map(({ style: _style, ...axis }) => axis))
      .toEqual(expected[kind]?.map(({ style: _style, ...axis }) => axis));
  }
  expect(actual.cells).toEqual(expected.cells);
});

it("prints repeated heights and hidden axes with identical text positions", async () => {
  const actual = await pdfText(await writePdf(book, [], context));
  const expected = await pdfText(await writePdf(expanded, [], context));
  expect(actual.runs).toEqual(expected.runs);
  expect(actual.runs.map(run => run.text)).not.toContain("3");
  expect(actual.runs.map(run => run.text)).not.toContain("4");
});
