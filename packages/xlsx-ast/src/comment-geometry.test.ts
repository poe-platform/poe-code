import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import type { Workbook, ImportedValue } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 10000 } };
const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const shape = `<v:shape style="position:absolute;margin-left:72pt;margin-top:24pt;width:144pt;height:60pt;z-index:3;visibility:visible"><x:ClientData ObjectType="Note"><x:Anchor>2, 12, 3, 6, 5, 8, 9, 10</x:Anchor><x:MoveWithCells/><x:Visible/><x:Row>1</x:Row><x:Column>1</x:Column></x:ClientData></v:shape>`;
function metadata(node: XmlElement): ImportedValue {
  return { name: node.localName, namespace: node.namespace, text: node.text,
    attributes: Object.fromEntries(node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/").map(a => [a.name, a.value])), children: node.children.map(metadata) };
}
async function output(edition: "2006" | "2008", bound = "B2", shapes = shape, replay = false): Promise<string> {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [], unsupportedRecords: [
    { source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: { name: "Objects", attributes: {}, children: [
      { name: "CellComment", attributes: { ObjectBound: bound, ObjectOffset: "1 0 1 0", Author: "Ada", Text: "edited note" }, children: [] }
    ] } },
    { source: "Gnumeric_Excel:xlsx", kind: "xml", disposition: "retained", data: metadata(parseXml(`<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:x="urn:schemas-microsoft-com:office:excel">${shapes}</xml>`)) }
  ] }] };
  const zip = createZipCodec(); let bytes = await createXlsxWriter(edition)(book, [], context);
  if (replay) bytes = await createXlsxWriter(edition)(await readXlsx(bytes, context), [], context);
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  const entry = archive.entries.find(entry => entry.name.endsWith('.vml'))!;
  const chunks = []; for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}
for (const edition of ["2006", "2008"] as const) {
  it(`preserves a retained note rectangle and movement flags after text edits (${edition})`, async () => {
    const xml = await output(edition);
    expect(xml).toContain('width:144pt;height:60pt');
    expect(xml).toContain('margin-left:72pt;margin-top:24pt');
    expect(xml).toContain('visibility:visible');
    expect(xml).toContain('<x:Anchor>2, 12, 3, 6, 5, 8, 9, 10</x:Anchor>');
    expect(xml).toContain('<x:Visible/>');
    expect(xml).toContain('<x:MoveWithCells/>');
    expect(xml).not.toContain('<x:SizeWithCells/>');
  });
  it(`retains note geometry through actual XLSX import and re-export (${edition})`, async () => {
    const xml = await output(edition, "B2", shape, true);
    expect(xml).toContain('width:144pt;height:60pt');
    expect(xml).toContain('<x:Anchor>2, 12, 3, 6, 5, 8, 9, 10</x:Anchor>');
    expect(xml).toContain('<x:Visible/>');
    expect(xml).not.toContain('<x:SizeWithCells/>');
  });
  it(`does not attach a removed or ambiguous note rectangle to another comment (${edition})`, async () => {
    expect(await output(edition, 'C3')).not.toContain('width:144pt');
    expect(await output(edition, 'B2', shape + shape)).not.toContain('width:144pt');
  });
}

it("does not copy relationships, executable styling or malformed anchors from retained VML", async () => {
  const hostile = shape.replace('width:144pt', 'width:expression(alert(1))').replace('margin-left:72pt', 'margin-left:url(https://example.invalid/private)')
    .replace('<v:shape ', '<v:shape href="https://example.invalid/private" ');
  const xml = await output("2008", "B2", hostile);
  expect(xml).not.toContain('example.invalid'); expect(xml).not.toContain('expression(');
  expect(xml).toContain('width:0.00pt'); expect(xml).toContain('height:60pt');
  const malformed = await output("2008", "B2", shape.replace('2, 12, 3, 6, 5, 8, 9, 10', '2, bad, 3, 6, 5, 8, 9, 10'));
  expect(malformed).not.toContain('width:144pt');
});

for (const edition of ["2006", "2008"] as const) {
  it(`retains explicit note protection flags through text edits and XLSX replay (${edition})`, async () => {
    const protectedShape = shape.replace("<x:Visible/>", "<x:Visible/><x:Locked>False</x:Locked><x:LockText>True</x:LockText>");
    const xml = await output(edition, "B2", protectedShape, true);
    expect(xml).toContain("<x:Locked>False</x:Locked>");
    expect(xml).toContain("<x:LockText>True</x:LockText>");
  });
}

it("retains valid protection spellings without copying ambiguous or unrelated flags", async () => {
  for (const value of ["", "true", "false", "t", "f", "1", "0"]) {
    const source = shape.replace("<x:Visible/>", `<x:Visible/><x:Locked>${value}</x:Locked><x:LockText>${value}</x:LockText>`);
    const xml = parseXml(await output("2008", "B2", source));
    const data = xml.children.find(n => n.localName === "shape")!.children.find(n => n.localName === "ClientData")!;
    for (const name of ["Locked", "LockText"]) expect(data.children.find(n => n.localName === name)?.text).toBe(value);
  }
  const flags = "<x:Locked>False</x:Locked><x:LockText>True</x:LockText>";
  const source = shape.replace("<x:Visible/>", flags);
  for (const candidate of [source + source, source.replace('ObjectType="Note"', 'ObjectType="Button"'),
    shape.replace("<x:Visible/>", '<foreign:Locked xmlns:foreign="urn:foreign">False</foreign:Locked>'),
    shape.replace("<x:Visible/>", '<x:Locked>invalid</x:Locked><x:LockText>invalid</x:LockText>')]) {
    const xml = await output("2008", "B2", candidate);
    expect(xml).not.toContain("<x:Locked"); expect(xml).not.toContain("<x:LockText");
  }
  expect(await output("2008", "C3", source)).not.toContain("<x:Locked");
});

// openpyxl emits scalar note geometry with ns1/ns2 prefixes and no Anchor.
for (const edition of ["2006", "2008"] as const) for (const anchored of [false, true]) {
  for (const edited of [false, true]) it(`retains openpyxl note geometry (${edition}, anchor=${anchored}, edit=${edited})`, async () => {
    const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/comment-no-anchor.xlsx", import.meta.url)));
    const [vmlName, vmlBytes] = [...entries].find(([name]) => name.endsWith(".vml"))!;
    const source = new TextDecoder().decode(vmlBytes);
    expect(source).not.toContain("Anchor");
    if (anchored) entries.set(vmlName, new TextEncoder().encode(source.replace("<ns2:Row>",
      "<ns2:Anchor>2, 12, 3, 6, 5, 8, 9, 10</ns2:Anchor><ns2:Row>")));
    const book = await readXlsx(createStoredZipArchive(Object.fromEntries(entries)), context);
    const sheet = book.sheets[0]!;
    const cells = edited ? [...sheet.cells, { row: 1, column: 1, value: { kind: "number" as const, value: 42 } }] : sheet.cells;
    const bytes = await createXlsxWriter(edition)({ ...book, sheets: [{ ...sheet, cells }] }, [], context);
    const saved = readZipArchiveEntries(bytes);
    const xml = parseXml(new TextDecoder().decode([...saved].find(([name]) => name.endsWith(".vml"))![1]));
    const note = xml.children.find(node => node.localName === "shape")!;
    const style = Object.fromEntries(note.attributes.find(attribute => attribute.name === "style")!.value
      .split(";").filter(Boolean).map(declaration => declaration.split(":").map(value => value.trim())));
    expect(style).toMatchObject({ "margin-left": "59.25pt", "margin-top": "1.5pt", width: "144px", height: "79px" });
    const data = note.children.find(node => node.localName === "ClientData")!;
    expect(data.children.find(node => node.localName === "Anchor")?.text)
      .toBe(anchored ? "2, 12, 3, 6, 5, 8, 9, 10" : "1, 15, 0, 10, 3, 15, 4, 4");
    expect(data.children.find(node => node.localName === "Row")?.text).toBe("0");
    expect(data.children.find(node => node.localName === "Column")?.text).toBe("0");
    const comments = new TextDecoder().decode(saved.get("xl/comments1.xml"));
    expect(comments).toContain("<author>QA</author>");
    expect(comments).toContain("Keep this note.");
    const reopened = await readXlsx(bytes, context);
    expect(reopened.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })))
      .toEqual(cells.map(({ row, column, value }) => ({ row, column, value })));
  });
}

it("keeps ambiguous and invalid anchorless notes from lending geometry", async () => {
  const unanchored = shape.replace("<x:Anchor>2, 12, 3, 6, 5, 8, 9, 10</x:Anchor>", "");
  for (const candidate of [unanchored + unanchored,
    unanchored.replace("<x:Row>1</x:Row>", "<x:Row>1</x:Row><x:Row>1</x:Row>"),
    unanchored.replace("<x:Row>1</x:Row>", "<x:Row>-1</x:Row>"),
    unanchored.replace("<x:Column>1</x:Column>", "<x:Column>16384</x:Column>"),
    unanchored.replace("<x:Row>", "<x:Anchor/><x:Row>")]) {
    expect(await output("2008", "B2", candidate)).not.toContain("width:144pt");
  }
  const hostile = unanchored.replace("width:144pt", "width:expression(alert(1))")
    .replace("margin-left:72pt", "margin-left:url(https://example.invalid/private)")
    .replace("<v:shape ", '<v:shape href="https://example.invalid/private" ');
  const xml = await output("2008", "B2", hostile);
  expect(xml).not.toContain("example.invalid");
  expect(xml).not.toContain("expression(");
  expect(xml).toContain("width:0.00pt");
  expect(xml).toContain("height:60pt");
});
