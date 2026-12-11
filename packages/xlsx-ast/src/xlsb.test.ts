import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read, write, utils } from "@e965/xlsx";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createXlsxWriter, probeXlsx, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 100000 } };
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/xlsb/poi-${name}.xlsb`, import.meta.url)));

it.each(["date", "hyperlink", "sample"])("detects and converts the binary %s workbook without an extension", async name => {
  const bytes = await fixture(name);
  expect(await probeXlsx(bytes, context)).toBe(true);
  const book = await readXlsx(bytes, context);
  const original = read(bytes, { type: "array", cellNF: true });
  expect(book.sheets.map(sheet => sheet.name)).toEqual(original.SheetNames);
  const output = read(await createXlsxWriter("2008")(book, [], context), { type: "array", cellNF: true });
  expect(output.SheetNames).toEqual(original.SheetNames);
  for (const sheet of original.SheetNames) for (const [address, cell] of Object.entries(original.Sheets[sheet]!)) {
    if (address.startsWith("!")) continue;
    expect(output.Sheets[sheet]![address], `${sheet}!${address}`).toMatchObject({ t: cell.t, v: cell.v });
  }
  if (name === "date") expect(output.Sheets.Sheet1!.A1).toMatchObject({ v: 41286, z: "m/d/yy" });
  if (name === "hyperlink") expect(output.Sheets.Sheet1!.A1.l.Target).toBe("http://tika.apache.org/");
  if (name === "sample") expect(output.Sheets.Sheet1!.B10.f).toBe("SUM(B1:B9)");
});

it("reads chunked range input and recalculates an imported binary SUM formula after an edit", async () => {
  const bytes = await fixture("sample");
  const source = { size: bytes.length, async read(offset: number, maximum: number) {
    return bytes.subarray(offset, offset + Math.min(17, maximum));
  } };
  expect(await probeXlsx(source, context)).toBe(true);
  const book = await readXlsx(source, context);
  const cells = book.sheets[0]!.cells;
  const edited = { ...book, sheets: book.sheets.map((sheet, index) => index ? sheet : { ...sheet,
    cells: cells.map(cell => cell.row === 0 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 1000 } } : cell) }) };
  const result = await recalculateWorkbook(edited, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.row === 9 && cell.column === 1)?.value).toEqual({ kind: "number", value: 5884 });
});

const zipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000, maxMembers: 100,
  maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
async function rewriteSheet(change: (bytes: Uint8Array) => Uint8Array) {
  const { createZipCodec } = await import("@poe-code/office-package");
  const zip = createZipCodec(), archive = await zip.readZipArchive(await fixture("sample"), zipLimits, context.signal);
  const entries = [];
  for (const entry of archive.entries) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(entry, zipLimits, context.signal)) chunks.push(chunk);
    const data = new Uint8Array(Buffer.concat(chunks));
    entries.push(await zip.makeZipEntry(entry.name, entry.name === "xl/worksheets/sheet1.bin" ? change(data) : data,
      { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, zipLimits, context.signal));
  }
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, zipLimits, context.signal);
}

it("rejects unknown binary records explicitly", async () => {
  const bytes = await rewriteSheet(data => new Uint8Array([...data.slice(0, -3), 0xfe, 0x7f, 0, ...data.slice(-3)]));
  await expect(readXlsx(bytes, context)).rejects.toThrow("Unsupported XLSB binary record 0x3ffe in xl/worksheets/sheet1.bin");
});

it("rejects a worksheet missing its closing binary record", async () => {
  const bytes = await rewriteSheet(data => data.slice(0, -3));
  await expect(readXlsx(bytes, context)).rejects.toThrow("Invalid XLSB");
});

it("rejects truncated and oversized binary record lengths", async () => {
  for (const payload of [[0x81, 1, 0, 0x80], [0x81, 1, 0, 0, 0xff, 0xff, 0xff, 0xff]]) {
    await expect(readXlsx(await rewriteSheet(() => new Uint8Array(payload)), context)).rejects.toThrow("Invalid XLSB");
  }
});

it("rejects unsupported binary formula tokens instead of silently using their cached value", async () => {
  const bytes = await rewriteSheet(data => {
    // B10's BrtFmlaNum has a 17-byte RPN expression, beginning with PtgArea.
    const sequence = Buffer.from("1100000025000000000800000001c001c019100000", "hex");
    const position = Buffer.from(data).indexOf(sequence); expect(position).toBeGreaterThan(0);
    const changed = data.slice(); changed[position + 4] = 0x18; return changed;
  });
  await expect(readXlsx(bytes, context)).rejects.toThrow("Unsupported XLSB formula token 0x18");
});

it.each([
  { cells: 19 }, { sheets: 2 }, { workbookNodes: 1 }, { workbookTextBytes: 1 }, { workbookWork: 1 }, { inflatedBytes: 100 }
])("enforces binary import limits %j", async limits => {
  await expect(readXlsx(await fixture("sample"), { ...context, limits: { ...context.limits, ...limits } })).rejects.toMatchObject({ code: "resource-limit" });
});


it("preserves scalar types, Unicode, custom formats, epoch and hidden sheets", async () => {
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([[true, false, -7, 1.25, "Zażółć 🐈"]]);
  sheet.F1 = { t: "e", v: 7 }; sheet.C1!.z = "0.0000"; sheet["!ref"] = "A1:F1";
  utils.book_append_sheet(source, sheet, "Visible");
  utils.book_append_sheet(source, utils.aoa_to_sheet([["hidden value"]]), "Hidden");
  source.Workbook = { WBProps: { date1904: true }, Sheets: [{ name: "Visible", Hidden: 0 }, { name: "Hidden", Hidden: 2 }] };
  const book = await readXlsx(new Uint8Array(write(source, { type: "array", bookType: "xlsb" })), context);
  expect(book.dateSystem).toBe("1904");
  expect(book.sheets[1]!.visibility).toBe("very-hidden");
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "boolean", value: true }, { kind: "boolean", value: false }, { kind: "number", value: -7 },
    { kind: "number", value: 1.25 }, { kind: "string", value: "Zażółć 🐈" }, { kind: "error", value: "#DIV/0!" }
  ]);
  expect(book.sheets[0]!.cells[2]!.format).toBe("0.0000");
});

it("reports unsupported formatting while retaining rich-string text", async () => {
  const diagnostics: string[] = [];
  await readXlsx(await fixture("sample"), { ...context, diagnostic: async diagnostic => { diagnostics.push(diagnostic.message); } });
  expect(diagnostics).toContain("XLSB binary record 0x13 in xl/sharedStrings.bin: rich-text formatting is not preserved; text is retained");
});

it("honors cancellation before reading a binary workbook", async () => {
  const controller = new AbortController(); const reason = new Error("cancelled binary import"); controller.abort(reason);
  await expect(readXlsx(await fixture("sample"), { ...context, signal: controller.signal })).rejects.toBe(reason);
});
