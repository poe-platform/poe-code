import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readText } from "./text.js";
import { readTextSource, readTextWorkbookSource } from "./text-source.js";

const context = (filename = "data.csv"): CapabilityContext => ({ signal: new AbortController().signal,
  environment: { locale: "C", timezone: "UTC", env: {} }, limits: defaultSsconvertLimits, inputFilename: filename, own() {} });

// Recorded Gnumeric 1.12.56 results; stf_parse_lines scans CRLF, LF and CR
// before stf_parse_options_guess_csv selects a quoted physical line.
it.each([
  ["CRLF with LF", '\r\n', 'line1\nline2', -1],
  ["CRLF with quoted comma", '\r\n', 'line1\nline2, x', -1],
  ["CRLF with escaped quotes", '\r\n', 'line1\nline2, "quoted"', -1],
  ["LF with LF", '\n', 'line1\nline2', -1],
  ["positive control", '\r\n', 'line1\nline2', 1]
] as const)("preserves columns and signs for %s", async (_name, ending, field, number) => {
  const text = `label,value${ending}"${field.replaceAll('"', '""')}",${number}${ending}`;
  const expected = [
    { row: 0, column: 0, value: { kind: "string", value: "label" } },
    { row: 0, column: 1, value: { kind: "string", value: "value" } },
    { row: 1, column: 0, value: { kind: "string", value: field } },
    { row: 1, column: 1, value: { kind: "number", value: number } }
  ];
  for (const encoding of ["utf8", "utf16le"] as const) {
    const bytes = Buffer.from(text, encoding);
    const charset = encoding === "utf8" ? "UTF-8" : "UTF-16LE";
    expect((await readText(bytes, context(), charset)).sheets[0]!.cells).toEqual(expected);
    for (const width of [1, 3, 19]) {
      const range = { size: bytes.length, async read(offset: number, maximum: number) {
        return bytes.subarray(offset, offset + Math.min(width, maximum));
      } };
      expect((await readTextSource(range, context(), charset)).sheets[0]!.cells).toEqual(expected);
      const source = await readTextWorkbookSource(range, context(), charset);
      expect(source).toBeDefined();
      for (let replay = 0; replay < 2; replay++) {
        const cells = [];
        for await (const cell of source!.cells("s1")) cells.push(cell);
        expect(cells).toEqual(expected);
      }
    }
  }
});

it("retains the native plain quote-minus separator hint", async () => {
  const book = await readText(new TextEncoder().encode('label,value\r\n"x",-1\r\n'), context());
  expect(book.sheets[0]!.cells).toEqual([
    { row: 0, column: 0, value: { kind: "string", value: "label,value" } },
    { row: 1, column: 0, value: { kind: "string", value: "x" } },
    { row: 1, column: 1, value: { kind: "number", value: 1 } }
  ]);
});

it.each(["\t", ":", ";", "|", "!", " "])("retains non-CSV separator %j", async separator => {
  const book = await readText(new TextEncoder().encode(`label${separator}value\r\nx${separator}-1\r\n`), context("data.txt"));
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "string", value: "label" }, { kind: "string", value: "value" },
    { kind: "string", value: "x" }, { kind: "number", value: -1 }
  ]);
});

it.each(["UTF-8", "UTF-16"])("preserves the larger mixed-ending %s workbook and inferred types", async encoding => {
  const text = 'id,text,number,flag,date\r\n'
    + '00123,Zażółć 🧪 東京,1234.5,TRUE,2024-02-29\r\n'
    + '00000,"line1\nline2, ""quoted""",-0.125,FALSE,2024-12-31\r\n'
    + '9,=1+1,1e3,,\r\n'
    + '10,  padding  ,-42,TRUE,1900-03-01\r\n';
  const bytes = encoding === "UTF-8" ? Buffer.from(text) : Buffer.from('\ufeff' + text, "utf16le");
  const range = { size: bytes.length, async read(offset: number, maximum: number) {
    return bytes.subarray(offset, offset + Math.min(maximum, 3));
  } };
  // The formula requires the evaluated array path rather than replayable cells.
  expect(await readTextWorkbookSource(range, context(), encoding)).toBeUndefined();
  const { sheets: [sheet] } = await readTextSource(range, context(), encoding);
  const rows = [
    ["id", "text", "number", "flag", "date"],
    [123, "Zażółć 🧪 東京", 1234.5, true, 45351],
    [0, 'line1\nline2, "quoted"', -0.125, false, 45657],
    [9, 2, 1000],
    [10, "  padding  ", -42, true, 61]
  ];
  expect(sheet!.cells.map(({ row, column, value }) => ({ row, column, value }))).toEqual(
    rows.flatMap((values, row) => values.map((value, column) => ({ row, column, value: { kind: typeof value, value } })))
  );
  expect(sheet!.cells.filter(cell => cell.column === 4).map(cell => cell.format)).toEqual(Array(4).fill("yyyy-mm-dd"));
  expect(sheet!.cells.find(cell => cell.row === 3 && cell.column === 1)).toMatchObject({ formula: "=1+1", cachedResult: { kind: "number", value: 2 } });
});

it.each([998, 999])("bounds hints to 999 physical lines with a quote after %i CRLF records", async rows => {
  const bytes = new TextEncoder().encode('a,b\r\n'.repeat(rows) + '"x",-1\r\n');
  const book = await readTextSource({ size: bytes.length, async read(offset, maximum) {
    return bytes.subarray(offset, offset + Math.min(maximum, 7));
  } }, context());
  // CRLF is one boundary even across reads. A quote on physical line 1000
  // cannot change the separator selected from the first 999 lines.
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: rows === 998 ? "a,b" : "a" });
  expect(book.sheets[0]!.cells.at(-1)!.value).toEqual({ kind: "number", value: rows === 998 ? 1 : -1 });
});
