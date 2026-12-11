import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import type { ImportedValue } from "@poe-code/spreadsheet-ast";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./index.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const attribute = (node: XmlElement, name: string) => node.attributes.find(item => item.name === name)!.value;
const child = (node: XmlElement, name: string) => node.children.find(item => item.localName === name);
function semantic(node: XmlElement | undefined): ImportedValue {
  return node ? { name: node.localName, namespace: node.namespace, text: node.text,
    attributes: Object.fromEntries(node.attributes.filter(item => item.namespace !== "http://www.w3.org/2000/xmlns/")
      .map(item => [item.namespace + ":" + item.localName, item.value])), children: node.children.map(semantic) } : null;
}
function worksheet(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const xml = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)!));
  const related = (source: string, type: string, id?: string) => {
    const rels = source ? posix.join(posix.dirname(source), "_rels", posix.basename(source) + ".rels") : "_rels/.rels";
    const relation = xml(rels).children.find(node => attribute(node, "Type").endsWith("/" + type)
      && (id === undefined || attribute(node, "Id") === id))!;
    return posix.resolve("/", posix.dirname(source), attribute(relation, "Target")).slice(1);
  };
  const workbook = related("", "officeDocument");
  const sheet = child(xml(workbook), "sheets")!.children[0]!;
  const name = related(workbook, "worksheet", attribute(sheet, "r:id"));
  return { node: xml(name), comments: () => xml(related(name, "comments")) };
}

for (const edition of ["2006", "2008"] as const) for (const edited of [false, true]) {
  it(`preserves all five enhanced protected ranges through public conversion (${edition}, edit=${edited})`, async () => {
    const input = await readFile(new URL("./fixtures/libreoffice-enhanced-protection.xlsx", import.meta.url));
    const original = worksheet(input).node;
    expect(child(original, "protectedRanges")!.children).toHaveLength(5);
    const diagnostics: string[] = [], output: Uint8Array[] = [];
    const engine = createEngine({ codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"],
      read: readXlsx, write: createXlsxWriter(edition), writeStream: createXlsxStreamWriter(edition) }] });
    try {
      await engine.convert({ input: { kind: "stream", filename: "input.xlsx", source: [input] },
        importType: "xlsx", exportType: "xlsx", recalc: true,
        ...(edited ? { updateExpressions: ["B1=Unrelated edit"] } : {}),
        destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes.slice()); } } }
      }, { signal: context.signal, diagnostic: async item => { diagnostics.push(item.message); } });
    } finally { await engine.dispose(); }
    const bytes = Buffer.concat(output), saved = worksheet(bytes).node;
    for (const name of ["sheetProtection", "protectedRanges"])
      expect(semantic(child(saved, name)), name).toEqual(semantic(child(original, name)));
    const names = saved.children.map(node => node.localName);
    expect(names.indexOf("protectedRanges")).toBe(names.indexOf("sheetProtection") + 1);
    expect(diagnostics.filter(message => message.includes("protectedRanges"))).toEqual([]);
    const before = await readXlsx(input, context), after = await readXlsx(bytes, context);
    const values = (book: typeof before) => book.sheets[0]!.cells.filter(cell => cell.column === 0)
      .map(({ row, column, value, formula }) => ({ row, column, value, formula }));
    expect(values(after)).toEqual(values(before));
    if (edited) expect(after.sheets[0]!.cells.find(cell => cell.column === 1)?.value).toEqual({ kind: "string", value: "Unrelated edit" });
    const properties = { ...before.properties };
    delete properties["meta:generator"];
    expect(after.properties).toMatchObject(properties);
    expect(after.sheets.map(sheet => sheet.name)).toEqual(before.sheets.map(sheet => sheet.name));
  });
}

it("retains protected ranges alongside existing formula caches, notes and workbook metadata after cell edits", async () => {
  const input = await readFile(new URL("./fixtures/libreoffice-enhanced-protection.xlsx", import.meta.url));
  const book = await readXlsx(input, context), sheet = book.sheets[0]!;
  const enriched = { ...book, properties: { ...book.properties, "dc:title": "Protected workbook" }, sheets: [{ ...sheet,
    cells: [...sheet.cells, { row: 0, column: 2, formula: "=1+2", value: { kind: "number" as const, value: 3 } }],
    unsupportedRecords: [...sheet.unsupportedRecords!, { source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained" as const,
      data: { name: "Objects", attributes: {}, children: [{ name: "CellComment", attributes: {
        ObjectBound: "A1", Author: "Reviewer", Text: "Keep this note." }, children: [] }] } }]
  }] };
  const before = await createXlsxWriter("2008")(enriched, [], context);
  const imported = await readXlsx(before, context), first = imported.sheets[0]!;
  const after = await createXlsxWriter("2008")({ ...imported, sheets: [{ ...first, cells: [...first.cells,
    { row: 0, column: 1, value: { kind: "string", value: "Edit" } }] }] }, [], context);
  expect(semantic(child(worksheet(after).node, "protectedRanges"))).toEqual(semantic(child(worksheet(input).node, "protectedRanges")));
  expect(semantic(worksheet(after).comments())).toEqual(semantic(worksheet(before).comments()));
  const reopened = await readXlsx(after, context);
  expect(reopened.sheets[0]!.cells.find(cell => cell.column === 2)).toMatchObject({ formula: "=1+2", value: { kind: "number", value: 3 } });
  expect(reopened.properties?.["dc:title"]).toBe("Protected workbook");
});

it("does not invent protected ranges for ordinary worksheet protection", async () => {
  const input = await readFile(new URL("./fixtures/libreoffice-enhanced-protection.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const ordinary = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    unsupportedRecords: sheet.unsupportedRecords!.filter(record => record.kind !== "protectedRanges") })) };
  const first = await createXlsxWriter("2008")(ordinary, [], context);
  const second = await createXlsxWriter("2008")(await readXlsx(first, context), [], context);
  expect(child(worksheet(second).node, "protectedRanges")).toBeUndefined();
  expect(semantic(child(worksheet(second).node, "sheetProtection"))).toEqual(semantic(child(worksheet(input).node, "sheetProtection")));
});
