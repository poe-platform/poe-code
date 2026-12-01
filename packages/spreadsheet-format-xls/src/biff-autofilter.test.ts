import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { biffNode } from "./biff-metadata.js";
import { readBiffRecords, readCfb } from "./biff-binary.js";
import { readBiff } from "./biff.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xls/database.xls at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
// SHA256: 5eb0136a73561039faaf4181537575a2e00205b10aa876a76f0fa3177c3f63bd.
const fixture = readFileSync(new URL("./fixtures/database.xls", import.meta.url));
const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100000 } };

it("imports the BIFF AutoFilter range without changing cells or hidden rows", async () => {
  const book = await readBiff(fixture, context);
  expect(book.sheets.map(s => s.name)).toEqual(["Sheet1", "Sheet2", "Sheet3"]);
  const sheet = book.sheets[0]!;
  expect(sheet.cells).toHaveLength(24);
  expect(sheet.rows?.filter(r => r.hidden).map(r => r.index)).toEqual([1, 2, 4, 5]);
  expect(sheet.unsupportedRecords).toContainEqual({ source: "Gnumeric_XmlIO:sax", kind: "Filters", disposition: "retained",
    data: biffNode("Filters", {}, "", [biffNode("Filter", { Area: "A1:D6" })]) });
  expect(book.sheets.slice(1).every(s => !s.unsupportedRecords?.some(r => r.kind === "Filters"))).toBe(true);
});

for (const variant of ["no-info", "ordinary-name", "wrong-width"]) it(`does not infer a filter from ${variant}`, async () => {
  const stream = Uint8Array.from(readCfb(fixture, context).get("Workbook")!);
  const records = readBiffRecords(stream, context);
  const info = records.find(r => r.opcode === 0x9d)!;
  const name = records.find(r => r.opcode === 0x18 && r.data.u16(0) & 0x20 && r.data.u8(15) === 13)!;
  if (variant === "no-info") { stream[info.offset] = 0x9b; }
  else if (variant === "wrong-width") { stream[info.offset + 4] = 3; }
  else { stream[name.offset + 4] = stream[name.offset + 4]! & ~0x20; }
  const book = await readBiff(stream, context);
  expect(book.sheets.every(s => !s.unsupportedRecords?.some(r => r.kind === "Filters"))).toBe(true);
});
