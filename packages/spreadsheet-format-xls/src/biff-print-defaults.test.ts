import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { Binary, type BiffRecord } from "./biff-binary.js";
import { readBiffMetadata, readBiffMetadataSource } from "./biff-metadata.js";
import { readBiff } from "./biff.js";
import { xlsFormat } from "./index.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 2, operations: 10000 } };
// LibreOffice (MPL-2.0), sc/qa/unit/data/xls/formula-reference.xls at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
// SHA256: a520ce8e1e28ef5dbf5a83842f818f89f7ea6d90783f0cefa8247c3c99c25ef4
const fixture = readFileSync(new URL("./fixtures/formula-reference.xls", import.meta.url));
const empty = { Left: "", Middle: "", Right: "" };
const record = (opcode: number, bytes: number[] | Uint8Array): BiffRecord => ({ opcode, offset: 0, data: new Binary(Uint8Array.from(bytes)) });

for (const source of [false, true]) {
  async function parse(records: BiffRecord[], revision = 8) {
    const result = source ? await readBiffMetadataSource({ length: records.length, async get(index) { return records[index]; } }, revision, 1252, context)
      : readBiffMetadata(records, revision, 1252, context);
    return metadataNode(result.records.find(record => record.kind === "PrintInformation")?.data)!;
  }
  it(`clears authored headers with zero-byte records (${source ? "source" : "buffer"})`, async () => {
    for (const revision of [4, 7, 8]) {
      const title = revision === 8 ? [1, 0, 0, 65] : [1, 65];
      const print = await parse([record(0x14, title), record(0x15, title), record(0x14, []), record(0x15, [])], revision);
      for (const name of ["Header", "Footer"]) expect(print.children.find(node => node.name === name)?.attributes).toEqual(empty);
    }
  });
  it(`uses XLS defaults without inventing printer settings (${source ? "source" : "buffer"})`, async () => {
    const print = await parse([]);
    for (const name of ["Header", "Footer"]) expect(print.children.find(node => node.name === name)?.attributes).toEqual(empty);
    for (const name of ["paper", "orientation", "Scale", "copies", "first_page_number"]) expect(print.children.find(node => node.name === name)).toBeUndefined();
    const margins = print.children.find(node => node.name === "Margins")!;
    for (const [name, millimeters] of [["left", 19], ["right", 19], ["top", 25], ["bottom", 25], ["header", 13], ["footer", 13]] as const)
      expect(Number(margins.children.find(node => node.name === name)?.attributes.Points)).toBeCloseTo(millimeters * 72 / 25.4);
  });
  it(`ignores invalid SETUP printer fields but keeps independent margins (${source ? "source" : "buffer"})`, async () => {
    const bytes = new Uint8Array(34), view = new DataView(bytes.buffer);
    view.setUint16(0, 1, true); view.setUint16(2, 75, true); view.setUint16(4, 42, true); view.setUint16(10, 4, true);
    view.setFloat64(16, 0.5, true); view.setFloat64(24, 0.25, true); view.setUint16(32, 3, true);
    const print = await parse([record(0xa1, bytes)]);
    for (const name of ["paper", "orientation", "Scale", "copies", "first_page_number"]) expect(print.children.find(node => node.name === name)).toBeUndefined();
    expect(print.children.find(node => node.name === "Margins")?.children.find(node => node.name === "header")?.attributes.Points).toBe("36");
    view.setUint16(10, 0, true);
    const margin = new Uint8Array(8); new DataView(margin.buffer).setFloat64(0, 0.25, true);
    const authored = await parse([record(0xa1, bytes), record(0x26, margin), record(0x14, [3, 0, 0, 38, 67, 65])]);
    expect(authored.children.find(node => node.name === "orientation")?.text).toBe("landscape");
    expect(authored.children.find(node => node.name === "paper")?.text).toBe("na_letter");
    expect(authored.children.find(node => node.name === "Scale")?.attributes.percentage).toBe("75");
    expect(authored.children.find(node => node.name === "Header")?.attributes).toEqual({ ...empty, Middle: "A" });
    expect(authored.children.find(node => node.name === "Margins")?.children.find(node => node.name === "left")?.attributes.Points).toBe("18");
  });
}

it("imports the real workbook identically through buffered and staged source paths", async () => {
  const buffered = await readBiff(fixture, context);
  const fs = createMemoryFuseFileSystem(), engine = createEngine({ formats: [xlsFormat], workingFiles: { fs, directory: "/" } });
  try {
    const streamed = await engine.readWorkbook({ kind: "range", source: { size: fixture.length,
      async read(position, length) { return fixture.subarray(position, position + Math.min(length, 257)); } } },
    { importType: "Gnumeric_Excel:excel" }, { signal: context.signal });
    expect(streamed).toEqual(buffered);
    expect(buffered.sheets.map(sheet => sheet.name)).toEqual(["One", "Two"]);
    for (const [index, sheet] of buffered.sheets.entries()) {
      const print = metadataNode(sheet.unsupportedRecords?.find(record => record.kind === "PrintInformation")?.data)!;
      for (const name of ["Header", "Footer"]) expect(print.children.find(node => node.name === name)?.attributes).toEqual(empty);
      expect(print.children.find(node => node.name === "paper")?.text).toBe(index === 0 ? "na_letter" : undefined);
      expect(print.children.find(node => node.name === "orientation")?.text).toBe(index === 0 ? "portrait" : undefined);
    }
  } finally { await engine.dispose(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
