import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100000, workbookWork: 10000000 } };
const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const fixture = () => readFile(new URL("./fixtures/checkbox-form-control.xlsx", import.meta.url));
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function descendants(node: XmlElement, name: string): XmlElement[] {
  return [...(node.localName === name ? [node] : []), ...node.children.flatMap(child => descendants(child, name))];
}
async function parts(bytes: Uint8Array) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  const result = new Map<string, XmlElement>();
  for (const entry of archive.entries) {
    const chunks = []; for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
    result.set(entry.name, parseXml(Buffer.concat(chunks).toString()));
  }
  return result;
}
for (const edition of ["2006", "2008"] as const) it(`retains the Excel checkbox, caption, anchors and relationships on repeated ${edition} saves`, async () => {
  const original = await parts(await fixture());
  let book = await readXlsx(await fixture(), context);
  for (let pass = 0; pass < 2; pass++) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => ({ ...cell, value: { kind: "number" as const, value: 42 } })) })) };
    const diagnostics: string[] = [];
    const bytes = await createXlsxWriter(edition)(book, [], { ...context, diagnostic: async d => { diagnostics.push(d.message); } });
    const saved = await parts(bytes), worksheet = saved.get("xl/worksheets/sheet1.xml")!;
    const control = descendants(worksheet, "control")[0];
    expect(control).toBeDefined();
    expect(attribute(control!, "name")).toBe("Check Box 1");
    expect(descendants(control!, "anchor").map(n => n.children.map(c => c.children.map(v => v.text))))
      .toEqual(descendants(original.get("xl/worksheets/sheet1.xml")!, "anchor").map(n => n.children.map(c => c.children.map(v => v.text))));
    const relationships = saved.get("xl/worksheets/_rels/sheet1.xml.rels")!.children;
    for (const [element, relation] of [["control", "ctrlProp"], ["drawing", "drawing"], ["legacyDrawing", "vmlDrawing"]]) {
      const ref = descendants(worksheet, element!)[0]!;
      const rel = relationships.find(r => attribute(r, "Id") === attribute(ref, "id"))!;
      expect(attribute(rel, "Type")).toBe(`http://schemas.openxmlformats.org/officeDocument/2006/relationships/${relation}`);
      const target = new URL(attribute(rel, "Target")!, "https://package/xl/worksheets/sheet1.xml").pathname.slice(1);
      const part = saved.get(target)!;
      expect(part).toBeDefined();
      if (relation === "ctrlProp") expect(attribute(part, "objectType")).toBe("CheckBox");
      if (relation === "drawing") expect(descendants(part, "t").map(n => n.text)).toContain("Check Box 1");
      if (relation === "vmlDrawing") {
        expect(attribute(descendants(part, "ClientData")[0]!, "ObjectType")).toBe("Checkbox");
        expect(descendants(part, "Anchor").map(n => n.text.trim())).toEqual(["1, 22, 3, 3, 3, 30, 6, 1"]);
        expect(descendants(part, "font")[0]!.text.split(/\s+/).join(" ")).toBe("Check Box 1");
      }
    }
    expect(diagnostics.filter(d => ["formControls", "drawing", "legacyDrawing", "wsDr"].some(kind => d.includes(`record '${kind}'`)))).toEqual([]);
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 42 });
  }
});

it("keeps controls alongside added and edited notes without duplicating the VML relationship", async () => {
  let book = await readXlsx(await fixture(), context);
  const note = (text: string) => ({ source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained" as const,
    data: { name: "Objects", attributes: {}, children: [{ name: "CellComment", attributes: { ObjectBound: "A1", Author: "Ada", Text: text }, children: [] }] } });
  for (const text of ["first note", "edited note", undefined]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, unsupportedRecords: [
      ...sheet.unsupportedRecords!.filter(record => record.kind !== "Objects"), ...(text ? [note(text)] : [])
    ] })) };
    const bytes = await createXlsxWriter("2008")(book, [], context), saved = await parts(bytes);
    const relations = saved.get("xl/worksheets/_rels/sheet1.xml.rels")!.children;
    const vml = relations.filter(r => attribute(r, "Type")!.endsWith("/vmlDrawing"));
    expect(vml).toHaveLength(1);
    const target = new URL(attribute(vml[0]!, "Target")!, "https://package/xl/worksheets/sheet1.xml").pathname.slice(1);
    const types = descendants(saved.get(target)!, "ClientData").map(n => attribute(n, "ObjectType"));
    expect(types).toEqual(text ? ["Checkbox", "Note"] : ["Checkbox"]);
    const shapeTypes = descendants(saved.get(target)!, "shapetype").map(n => attribute(n, "id"));
    expect(new Set(shapeTypes).size).toBe(shapeTypes.length);
    expect(descendants(saved.get("xl/worksheets/sheet1.xml")!, "legacyDrawing")).toHaveLength(1);
    book = await readXlsx(bytes, context);
    const objects = book.sheets[0]!.unsupportedRecords?.find(record => record.kind === "Objects");
    if (text) expect(JSON.stringify(objects)).toContain(text);
  }
});

it("allocates separate control parts when a form sheet is copied", async () => {
  const book = await readXlsx(await fixture(), context), sheet = book.sheets[0]!;
  const saved = await parts(await createXlsxWriter("2008")({ ...book, sheets: [sheet, { ...sheet, id: "copy", name: "Copy" }] }, [], context));
  const targets = [1, 2].map(index => saved.get(`xl/worksheets/_rels/sheet${index}.xml.rels`)!.children.map(r => attribute(r, "Target")));
  expect(targets[0]!.filter(target => targets[1]!.includes(target))).toEqual([]);
  for (const index of [1, 2]) expect(descendants(saved.get(`xl/worksheets/sheet${index}.xml`)!, "control")).toHaveLength(1);
});
