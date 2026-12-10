import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readBiff } from "./biff.js";
import { xlsFormat } from "./index.js";
import { readCfb, readBiffRecords } from "./biff-binary.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 10000 } };
// Apache POI (Apache-2.0), test-data/spreadsheet/FormulaRefs.xls at
// 52401ba0d834014c098a60873f24022ee401df3f.
// SHA256: 4ad5856035aadace3ee46bfe0ad8e26e8a31f1f39eb67f28e4524a84276976cd
const fixture = readFileSync(new URL("./fixtures/FormulaRefs.xls", import.meta.url));

it.each([false, true])("retains actual external cells and workbook identities (range: %s)", async range => {
  const engine = createEngine({ formats: [xlsFormat], workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/" } });
  try {
    const book = range ? await engine.readWorkbook({ kind: "range", source: { size: fixture.length,
      async read(offset, length) { return fixture.subarray(offset, offset + length); } } }, { importType: "Gnumeric_Excel:excel" }, { signal: context.signal })
      : await readBiff(fixture, context);
    expect(book.sheets.map(sheet => sheet.name)).toEqual(["Sheet1", "Sheet2", "Sheet3"]);
    expect(book.sheets.slice(1).every(sheet => sheet.cells.length === 0)).toBe(true);
    const links = book.unsupportedRecords!.filter(record => record.kind === "externalLink");
    expect(links).toHaveLength(2);
    for (const [index, link] of links.entries()) {
      expect(link.data).toMatchObject({ externalNameDefinitions: {
        workbook: index === 0 ? "Formulas2.xls" : "http://gagravarr.org/FormulaRefs.xls", sheets: ["Sheet1", "Sheet2", "Sheet3"]
      } });
      const cache = metadataNode(link.data)!.children[0]!.children[0]!;
      expect(cache.name).toBe("sheetDataSet");
      expect(cache.children[0]!.attributes.sheetId).toBe("0");
      const cell = cache.children[0]!.children[0]!.children[0]!;
      expect(cell.attributes).toEqual({ r: index === 0 ? "B2" : "B1", t: "n" });
      expect(cell.children[0]!.text).toBe("112");
    }
  } finally { await engine.dispose(); }
});

const record = (opcode: number, bytes: number[]) => [opcode & 255, opcode >> 8, bytes.length & 255, bytes.length >> 8, ...bytes];
function cacheFixture(values: number[], count = 1, sheet = 1, first = 0, last = 0) {
  return Uint8Array.from([
    ...record(0x809, [0, 6, 5, 0]),
    ...record(0x1ae, [2, 0, 8, 0, 0, ...new TextEncoder().encode('book.xls'), 1, 0, 0, 65, 1, 0, 0, 66]),
    ...record(0x59, [count & 255, count >> 8, sheet, 0]),
    ...record(0x5a, [last, first, 7, 0, ...values]),
    ...record(10, []), ...record(0x809, [0, 6, 16, 0]), ...record(10, [])
  ]);
}

it("preserves typed caches on the declared sheet, including Unicode and unavailable slots", async () => {
  const number = [...new Uint8Array(new Float64Array([42]).buffer)];
  const book = await readBiff(cacheFixture([
    1, ...number, 2, 2, 0, 1, 97, 0, 233, 0,
    4, 1, 0, 0, 0, 0, 0, 0, 0, 16, 7, 0, 0, 0, 0, 0, 0, 0, 0, ...Array(8).fill(0)
  ], 1, 1, 2, 6), context);
  const link = book.unsupportedRecords!.find(record => record.kind === "externalLink")!;
  const sheet = metadataNode(link.data)!.children[0]!.children[0]!.children[0]!;
  expect(sheet.attributes.sheetId).toBe("1");
  expect(sheet.children[0]!.children.map(cell => [cell.attributes.r, cell.attributes.t, cell.children[0]!.text]))
    .toEqual([["C8", "n", "42"], ["D8", "str", "aé"], ["E8", "b", "1"], ["F8", "e", "#DIV/0!"]]);
});

it.each([
  [cacheFixture([1, 0]), "truncated"],
  [cacheFixture([3, ...Array(8).fill(0)]), "value type"],
  [cacheFixture([0, ...Array(8).fill(0)], 2), "missing external cache row"],
  [cacheFixture([0, ...Array(8).fill(0)], 0), "without XCT"],
  [cacheFixture([0, ...Array(8).fill(0)], 1, 2), "without workbook sheet"],
  [cacheFixture([0, ...Array(8).fill(0)], 1, 0, 2, 1), "column range"]
] as const)("rejects malformed cache records (%#)", async (bytes, error) => {
  await expect(readBiff(bytes, context)).rejects.toThrow(error);
});

it("charges cached cells against the input cell limit", async () => {
  await expect(readBiff(cacheFixture([0, ...Array(8).fill(0)]), { ...context, limits: { ...context.limits, cells: 0 } }))
    .rejects.toThrow("cells limit");
});

it("reads source caches independently of the formula result caches", async () => {
  const stream = readCfb(fixture, context).get("Workbook")!.slice();
  for (const record of readBiffRecords(stream, context)) if (record.opcode === 0x5a)
    record.data.view.setFloat64(5, 41, true);
  const book = await readBiff(stream, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
    .toEqual(Array.from({ length: 5 }, () => ({ kind: "number", value: 112 })));
  for (const link of book.unsupportedRecords!.filter(record => record.kind === "externalLink"))
    expect(metadataNode(link.data)!.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!.text).toBe("41");
});

it("reads Unicode cache strings across CONTINUE records", async () => {
  const bytes = cacheFixture([2, 2, 0, 0, 97, 98]);
  const chunks = readBiffRecords(bytes, context).flatMap(item => item.opcode === 0x5a
    ? [...record(0x5a, [0, 0, 7, 0, 2, 2, 0, 0, 97]), ...record(0x3c, [1, 233, 0])]
    : record(item.opcode, [...item.data.bytes]));
  const book = await readBiff(Uint8Array.from(chunks), context);
  const link = book.unsupportedRecords!.find(record => record.kind === "externalLink")!;
  expect(metadataNode(link.data)!.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!.children[0]!.text).toBe("aé");
});

it("combines separate CRN column ranges into one external row", async () => {
  const chunks = readBiffRecords(cacheFixture([4, 1, 0, 0, 0, 0, 0, 0, 0], 2), context).flatMap(item =>
    item.opcode === 0x5a ? [...record(item.opcode, [...item.data.bytes]), ...record(0x5a, [2, 2, 7, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0])]
      : record(item.opcode, [...item.data.bytes]));
  const book = await readBiff(Uint8Array.from(chunks), context);
  const link = book.unsupportedRecords!.find(record => record.kind === "externalLink")!;
  const rows = metadataNode(link.data)!.children[0]!.children[0]!.children[0]!.children;
  expect(rows).toHaveLength(1);
  expect(rows[0]!.children.map(cell => [cell.attributes.r, cell.children[0]!.text])).toEqual([["A8", "1"], ["C8", "0"]]);
});
