import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries, createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createVfsOutput } from "@poe-code/spreadsheet-engine/io/publication";
import { readXlsx } from "@poe-code/xlsx-ast";
import { odsFormat } from "./index.js";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function descendants(node: XmlElement): XmlElement[] { return [node, ...node.children.flatMap(descendants)]; }
function nodes(bytes: Uint8Array) {
  const entries = readZipArchiveEntries(bytes);
  return ["content.xml", "styles.xml"].flatMap(part => descendants(parseXml(new TextDecoder().decode(entries.get(part)))));
}
async function input(conditions?: string) {
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/conditional-formatting/cell-is.xlsx", import.meta.url)));
  if (!conditions) return bytes;
  const entries = readZipArchiveEntries(bytes);
  entries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>5</v></c><c r="B1"><f>A1+1</f><v>6</v></c></row></sheetData>${conditions}</worksheet>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}
const rule = (range: string, formula = "3", priority = 1, stop = 1) => `<conditionalFormatting sqref="${range}"><cfRule type="cellIs" operator="greaterThan" priority="${priority}" stopIfTrue="${stop}" dxfId="0"><formula>${formula}</formula></cfRule></conditionalFormatting>`;

it.each(["strict", "extended"] as const)("projects direct XLSX cellIs and differential font into %s ODS", async profile => {
  const bytes = await input(), original = bytes.slice(), book = await readXlsx(bytes, context), before = structuredClone(book);
  const output = await createOdfWriter(profile)(book, [], context), all = nodes(output);
  const map = all.find(n => n.name === "style:map");
  expect(map).toBeDefined();
  expect(attr(map!, "style:condition")).toBe("of:cell-content()>3");
  expect(attr(map!, "style:base-cell-address")).toBe("'Generated'.A1");
  const differential = all.find(n => n.name === "style:style" && attr(n, "style:name") === attr(map!, "style:apply-style-name"))!;
  const font = differential.children.find(n => n.name === "style:text-properties")!;
  expect(attr(font, "fo:color")).toBe("#cc0000");
  expect(attr(font, "fo:font-weight")).toBe("bold");
  const conditional = all.find(n => n.children.includes(map!))!;
  const cells = all.filter(n => n.name === "table:table-cell" && attr(n, "table:style-name") === attr(conditional, "style:name"));
  expect(cells).toHaveLength(1); expect(attr(cells[0]!, "office:value")).toBe("5");
  expect((await readOdf(output, context)).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 5 });
  expect(bytes).toEqual(original); expect(book).toEqual(before);
});

it("keeps live relative bounds, sparse blank targets, cell formulas and base formatting", async () => {
  const book = await readXlsx(await input(rule("A1 C3:C1048576", "$B1+1")), context);
  const sheet = book.sheets[0]!;
  const output = await createOdfWriter("strict")({ ...book, sheets: [{ ...sheet,
    cells: sheet.cells.map(cell => cell.column === 0 ? { ...cell, format: "0.00" } : cell) }] }, [], context);
  const all = nodes(output), maps = all.filter(n => n.name === "style:map");
  expect(maps.length).toBeGreaterThan(0);
  for (const map of maps) {
    expect(attr(map, "style:condition")).toBe("of:cell-content()>[.$B1]+1");
    expect(attr(map, "style:base-cell-address")).toBe("'Generated'.A1");
  }
  const cells = all.filter(n => n.name === "table:table-cell");
  expect(cells.length).toBeLessThan(12);
  expect(cells.find(n => attr(n, "table:formula"))?.attributes).toContainEqual(expect.objectContaining({ name: "table:formula", value: "of:=[.A1]+1" }));
  const a1 = cells.find(n => attr(n, "office:value") === "5")!;
  const conditional = all.find(n => n.name === "style:style" && attr(n, "style:name") === attr(a1, "table:style-name"))!;
  const base = all.find(n => n.name === "style:style" && attr(n, "style:name") === attr(conditional, "style:parent-style-name"))!;
  expect(attr(base, "style:data-style-name")).toBeDefined();
  expect(all.some(n => attr(n, "table:number-rows-repeated") === "1048574")).toBe(true);
});

it.each(["cellIs", "dataBar", "colorScale", "iconSet", "containsText"])("converts or rejects %s without altering input or losing prior output", async type => {
  const bytes = await input(type === "cellIs" ? undefined : `<conditionalFormatting sqref="A1"><cfRule type="${type}" priority="1"/></conditionalFormatting>`);
  const fs = createMemoryFuseFileSystem(), prior = new TextEncoder().encode("previous output");
  await writeFuseFile(fs, "/input.xlsx", bytes); await writeFuseFile(fs, "/output.ods", prior);
  const engine = createEngine({ formats: [odsFormat], codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx }],
    workingFiles: { fs, directory: "/", cacheBytes: 16384 }, filesystem: { async read(uri) { return [await readFuseFile(fs, uri)]; },
      async write() { throw new Error("expected transactional output"); }, openOutput: createVfsOutput(fs) } });
  try {
    const conversion = engine.convert({ input: { kind: "resource", uri: "/input.xlsx" }, destination: { kind: "resource", uri: "/output.ods" }, importType: "xlsx", recalc: true }, { signal: context.signal });
    if (type === "cellIs") {
      expect((await conversion).exitCode).toBe(0);
      const all = nodes(await readFuseFile(fs, "/output.ods"));
      expect(attr(all.find(n => n.name === "style:map")!, "style:condition")).toBe("of:cell-content()>3");
      expect(attr(all.find(n => n.name === "table:table-cell")!, "office:value")).toBe("5");
    } else {
      await expect(conversion).rejects.toThrow(`type '${type}'`);
      expect(await readFuseFile(fs, "/output.ods")).toEqual(prior);
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(bytes);
  } finally { await engine.dispose(); await fs.destroy(); }
});

it("orders intersecting rules and diagnoses cumulative differential styles", async () => {
  const bytes = await input(rule("A1:A3", "3", 2) + rule("A2:B4", "8", 1));
  const output = await createOdfWriter("strict")(await readXlsx(bytes, context), [], context), all = nodes(output);
  const combined = all.filter(n => n.name === "style:style").map(n => n.children.filter(c => c.name === "style:map"));
  expect(combined.map(maps => maps.map(map => attr(map, "style:condition")))).toContainEqual(["of:cell-content()>8", "of:cell-content()>3"]);
  const accumulating = await input(rule("A1:A3", "3", 2) + rule("A2:B4", "8", 1, 0));
  await expect(createOdfWriter("strict")(await readXlsx(accumulating, context), [], context)).rejects.toThrow("cumulative conditional styles");
});

it.each([
  ['<conditionalFormatting sqref="A1"><cfRule type="cellIs" operator="greaterThan" priority="1" dxfId="99"><formula>3</formula></cfRule></conditionalFormatting>', "differential style '99'"],
  ['<extLst><ext><conditionalFormattings/></ext></extLst>', "extended rules"],
  [rule("A1", "SUM("), "formula"]
])("rejects unsupported conditional metadata", async (conditions, message) => {
  const book = await readXlsx(await input(conditions), context), before = structuredClone(book);
  await expect(createOdfWriter("strict")(book, [], context)).rejects.toThrow(message);
  expect(book).toEqual(before);
});

it("exports expression rules without evaluating their relative formulas", async () => {
  const book = await readXlsx(await input('<conditionalFormatting sqref="C3:C4"><cfRule type="expression" priority="1" dxfId="0"><formula>$B3&gt;10</formula></cfRule></conditionalFormatting>'), context);
  const map = nodes(await createOdfWriter("strict")(book, [], context)).find(n => n.name === "style:map")!;
  expect(attr(map, "style:condition")).toBe("of:is-true-formula([.$B3]>10)");
  expect(attr(map, "style:base-cell-address")).toBe("'Generated'.C3");
});

it("honors metadata limits and cancellation during conditional export", async () => {
  const book = await readXlsx(await input(), context);
  await expect(createOdfWriter("strict")(book, [], { ...context, limits: { ...context.limits, workbookNodes: 1 } })).rejects.toThrow("limit");
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await expect(createOdfWriter("strict")(book, [], { ...context, signal: controller.signal })).rejects.toThrow("cancelled");
});

it("keeps the foreground color of a solid differential fill", async () => {
  const book = await readXlsx(await input(), context);
  const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const filled = { ...book, unsupportedRecords: book.unsupportedRecords?.map(record => record.kind !== "dxfs" ? record : {
    ...record, data: { name: "dxfs", namespace, children: [{ name: "dxf", namespace, children: [{ name: "fill", namespace, children: [
      { name: "patternFill", namespace, attributes: { patternType: "solid" }, children: [
        { name: "fgColor", namespace, attributes: { rgb: "FF00CC00" } }, { name: "bgColor", namespace, attributes: { rgb: "FFFF0000" } }
      ] }
    ] }] }] }
  }) ?? [] };
  const all = nodes(await createOdfWriter("strict")(filled, [], context)), map = all.find(n => n.name === "style:map")!;
  const target = all.find(n => n.name === "style:style" && attr(n, "style:name") === attr(map, "style:apply-style-name"))!;
  expect(attr(target.children.find(n => n.name === "style:table-cell-properties")!, "fo:background-color")).toBe("#00cc00");
});
