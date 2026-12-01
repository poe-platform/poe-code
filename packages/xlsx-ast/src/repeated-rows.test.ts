import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { WorkbookSource } from "@poe-code/spreadsheet-engine/codecs/types";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import type { AxisMetadata, Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxStreamWriter, createXlsxWriter } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
  own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
const attr = (node: ReturnType<typeof parseXml>, name: string) => node.attributes.find(a => a.name === name)?.value;

it.each([[false, false], [true, false], [false, true], [true, true]])("compacts baseline rows but retains cells and row exceptions (source=%s, gaps=%s)", async (source, gaps) => {
  const rows: AxisMetadata[] = [
    { index: 0, repetitions: 1048570, sizePoints: 12.1 },
    { index: 1048570, sizePoints: 24 },
    { index: 1048571, sizePoints: 12.1, hidden: true },
    { index: 1048572, sizePoints: 12.1, outlineLevel: 2, collapsed: true },
    { index: 1048573, sizePoints: 12.1, style: { gnumeric: { name: "Style", attributes: { Format: "0.00" }, children: [] } } },
    ...gaps ? [] : [{ index: 1048574, repetitions: 2, sizePoints: 12.1 }]
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", size: { rows: 1048576, columns: 128 }, rows,
    cells: [{ row: 0, column: 0, value: { kind: "number", value: 12345 } },
      { row: 200, column: 1, value: { kind: "number", value: 0 } }] }] };
  const replay: WorkbookSource = {
    metadata: { sheets: [{ ...book.sheets[0]!, rows: [], columns: [], cells: [] }] },
    async *axes(_id, kind) { if (kind === "rows") yield* rows; },
    async *cells() { yield* book.sheets[0]!.cells; }
  };
  const chunks = [], writer = createXlsxStreamWriter("2008");
  const bounded = { ...context, limits: { ...context.limits, workbookWork: 100000, workbookNodes: 1000 } };
  for await (const chunk of source ? writer(replay, [], bounded) : writer(book, [], bounded)) chunks.push(chunk);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(Buffer.concat(chunks)).get("xl/worksheets/sheet1.xml")));
  expect(attr(xml.children.find(n => n.localName === "sheetFormatPr")!, "defaultRowHeight")).toBe("12.1");
  const output = xml.children.find(n => n.localName === "sheetData")!.children;
  expect(output.map(n => attr(n, "r"))).toEqual(["1", "201", "1048571", "1048572", "1048573", "1048574", ...gaps ? ["1048575", "1048576"] : []]);
  if (gaps) expect(output.slice(-2).map(n => attr(n, "ht"))).toEqual(["12.75", "12.75"]);
  expect(attr(output[2]!, "ht")).toBe("24");
  expect(attr(output[3]!, "hidden")).toBe("1");
  expect(attr(output[4]!, "outlineLevel")).toBe("2");
  expect(attr(output[4]!, "collapsed")).toBe("1");
  expect(attr(output[5]!, "customFormat")).toBe("1");
  expect(attr(output[5]!, "s")).not.toBe("0");
  expect(output.slice(0, 2).map(n => n.children[0]!.children[0]!.text)).toEqual(["12345", "0"]);
});

it("does not change the implicit height of gaps between row runs", async () => {
  const bytes = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Data", size: { rows: 256, columns: 128 },
    cells: [], rows: [{ index: 1, repetitions: 255, sizePoints: 24 }] }] }, [], context);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  expect(attr(xml.children.find(n => n.localName === "sheetFormatPr")!, "defaultRowHeight")).toBe("24");
  const output = xml.children.find(n => n.localName === "sheetData")!.children;
  expect(output).toHaveLength(1);
  expect(attr(output[0]!, "r")).toBe("1");
  expect(attr(output[0]!, "ht")).toBe("12.75");
});

it("delivers timer cancellation before expanding a large nondefault run", async () => {
  const controller = new AbortController(), reason = new Error("cancel row export");
  let writes = 0, end = 8;
  const backing = new Uint8Array(2 * 1024 * 1024);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Data", cells: [],
      rows: [{ index: 1, repetitions: 10000, sizePoints: 24, hidden: true }] }] }, [], {
      ...context, signal: controller.signal, createWorkingStorage() { return {
        allocate(length) { const at = end; end += length; if (end > backing.length) throw new Error("expanded row storage"); return at; },
        async read(position, length) { return backing.subarray(position, position + length); },
        async write(position, bytes) { writes++; backing.set(bytes, position); },
        async close() {}
      }; }
    })).rejects.toBe(reason);
    expect(writes).toBeLessThan(1000);
  } finally { clearTimeout(timer); }
});

it.each([false, true])("preserves implicit heights and metadata inside baseline runs (native=%s)", async native => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", size: { rows: 256, columns: 128 }, cells: [],
    ...native ? { unsupportedRecords: [{ source: "Gnumeric_Excel:xlsx", kind: "sheetFormatPr", disposition: "retained", data: {
      name: "sheetFormatPr", namespace: "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      attributes: { defaultRowHeight: "18" }, children: [], text: ""
    } }] } : { view: { defaultRowHeight: 18 } },
    rows: [{ index: 1, repetitions: 40, sizePoints: 24 }, { index: 42, hidden: true, outlineLevel: 1 },
      { index: 43, repetitions: 212, sizePoints: 24 }] }] };
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  expect(attr(xml.children.find(n => n.localName === "sheetFormatPr")!, "defaultRowHeight")).toBe("24");
  const output = xml.children.find(n => n.localName === "sheetData")!.children;
  expect(output.map(n => attr(n, "r"))).toEqual(["1", "42", "43", "256"]);
  expect(output.map(n => attr(n, "ht"))).toEqual(["18", "18", "18", "18"]);
  expect(attr(output[2]!, "hidden")).toBe("1");
  expect(attr(output[2]!, "outlineLevel")).toBe("1");
});

it("keeps the default when replacing a short run would expand larger gaps", async () => {
  const bytes = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Data", size: { rows: 256, columns: 128 },
    cells: [], rows: [{ index: 20, repetitions: 2, sizePoints: 24 }] }] }, [], context);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  expect(attr(xml.children.find(n => n.localName === "sheetFormatPr")!, "defaultRowHeight")).toBe("12.75");
  expect(xml.children.find(n => n.localName === "sheetData")!.children).toHaveLength(2);
});
