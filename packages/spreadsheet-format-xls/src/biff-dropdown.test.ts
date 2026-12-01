import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { Binary, type BiffRecord } from "./biff-binary.js";
import { readBiffMetadata, readBiffMetadataSource } from "./biff-metadata.js";
import { readBiff } from "./biff.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 10000 } };
// LibreOffice (MPL-2.0), sc/qa/unit/data/xls/pivottable_rowcolpage_field_filter.xls,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, SHA256
// ef4b6dc5cdd331a9fbae2d84226c0dd68fd4a416d8f1247bfb3abf998a6615d3.
const fixture = readFileSync(new URL("./fixtures/pivottable_rowcolpage_field_filter.xls", import.meta.url));
const dropdown = fixture.subarray(21304, 21374);
const record = (opcode: number, bytes: Uint8Array): BiffRecord => ({ opcode, offset: 0, data: new Binary(bytes) });

it("imports the original pivot workbook with dropdown objects", async () => {
  const workbook = await readBiff(fixture, context);
  expect(workbook.sheets.map(sheet => sheet.name)).toEqual(["Sheet2", "Sheet1"]);
  expect(workbook.sheets[0]!.cells.some(cell => cell.value?.kind === "number" && cell.value.value === 4270)).toBe(true);
});

for (const source of [false, true]) {
  const parse = async (records: BiffRecord[]) => source
    ? readBiffMetadataSource({ length: records.length, async get(index) { return records[index]; } }, 8, 1252, context)
    : readBiffMetadata(records, 8, 1252, context);
  it(`accepts the real dropdown and bounded continuations (source=${source})`, async () => {
    const expected = await parse([]);
    expect(await parse([record(0x5d, dropdown)])).toEqual(expected);
    for (let split = 50; split < dropdown.length; split++) {
      expect(await parse([record(0x5d, dropdown.subarray(0, split)), record(0x3c, dropdown.subarray(split))])).toEqual(expected);
    }
    const absent = Uint8Array.from(dropdown.subarray(0, 50)); absent[48] = absent[49] = 0;
    expect(await parse([record(0x5d, absent)])).toEqual(expected);
  });
  it(`rejects truncated dropdown fields and ordinary subrecords (source=${source})`, async () => {
    for (let end = 50; end < dropdown.length; end++) {
      await expect(parse([record(0x5d, dropdown.subarray(0, end))])).rejects.toThrow("truncated");
    }
    const broken = Uint8Array.from(dropdown); broken[24] = 255;
    await expect(parse([record(0x5d, broken)])).rejects.toThrow("truncated");
  });
  it(`bounds list formulas, item strings and selections (source=${source})`, async () => {
    const list = Uint8Array.from([...dropdown.subarray(0, 50),
      2, 0, 0, 0, // Formula byte count and opaque formula bytes.
      1, 0, 0, 0, 0x32, 0, 0, 0, // One item, strings and multiple selections.
      2, 0, 0, 65, 66, 1]); // "AB" and selected.
    list[4] = 0x12; // List box has no LbsDropData.
    const expected = await parse([record(0x2b, new Uint8Array([1, 0]))]);
    expect(await parse([record(0x5d, list), record(0x2b, new Uint8Array([1, 0]))])).toEqual(expected);
    // A continued Unicode string carries its own width flag.
    expect(await parse([record(0x5d, list.subarray(0, 66)), record(0x3c, new Uint8Array([0, 66, 1])),
      record(0x2b, new Uint8Array([1, 0]))])).toEqual(expected);
    for (let end = 50; end < list.length; end++) {
      await expect(parse([record(0x5d, list.subarray(0, end))])).rejects.toThrow("truncated");
    }
  });
}
