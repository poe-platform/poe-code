import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  externalReferences: { resolve() { throw new Error("Saving must not fetch the external workbook"); } } };
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const warning = "XLSX writer does not export workbook record 'externalLink'";
const original = await readFile(new URL("./fixtures/link-external-workbook-b.xlsx", import.meta.url));
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;

// Resolve package relationships: source and output legitimately use different part names.
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const document = (path: string) => parseXml(new TextDecoder().decode(parts.get(path)!));
  const relation = (owner: string, id: string) => {
    const path = posix.join(posix.dirname(owner), "_rels", posix.basename(owner) + ".rels");
    return document(path).children.find(node => attribute(node, "Id") === id)!;
  };
  const target = (owner: string, link: XmlElement) => posix.join(posix.dirname(owner), attribute(link, "Target")!);
  const workbookPath = target("", document("_rels/.rels").children.find(node => attribute(node, "Type") === rel + "/officeDocument")!);
  const workbook = document(workbookPath);
  const sheet = workbook.children.find(node => node.localName === "sheets")!.children[0]!;
  const worksheet = document(target(workbookPath, relation(workbookPath, attribute(sheet, "r:id")!)));
  const references = workbook.children.find(node => node.localName === "externalReferences")!;
  const reference = relation(workbookPath, attribute(references.children[0]!, "r:id")!);
  expect(attribute(reference, "Type")).toBe(rel + "/externalLink");
  const linkPath = target(workbookPath, reference);
  const externalBook = document(linkPath).children.find(node => node.localName === "externalBook")!;
  const external = relation(linkPath, attribute(externalBook, "r:id")!);
  expect(attribute(external, "Type")).toBe(rel + "/externalLinkPath");
  expect(attribute(external, "TargetMode")).toBe("External");
  expect(attribute(external, "Target")).toBe("link-external-workbook-a.xlsx");
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const cell = cells.find(node => attribute(node, "r") === "A1")!;
  expect(Number(cell.children.find(node => node.localName === "v")!.text)).toBe(30);
  return { formula: cell.children.find(node => node.localName === "f")!.text, cells, parts, externalBook };
}

it.each(["2006", "2008"] as const)("saves a minimal external link without a false loss warning in XLSX %s", async edition => {
  const source = inspect(original);
  expect(source.formula).toBe("SUM('[link-external-workbook-a.xlsx]Sheet0'!A1:B1)");
  expect(source.externalBook.children).toEqual([]);
  const book = await readXlsx(original, context);
  const edited = { ...book, sheets: [{ ...book.sheets[0]!, cells: [...book.sheets[0]!.cells,
    { row: 0, column: 1, value: { kind: "string" as const, value: "Review note" } }
  ] }] };
  const warnings: string[] = [];
  const bytes = await createXlsxWriter(edition)(edited, [], { ...context, diagnostic: async d => { warnings.push(d.message); } });
  const output = inspect(bytes);
  expect(output.formula).toBe("SUM('[1]Sheet0'!A1:B1)");
  const note = output.cells.find(node => attribute(node, "r") === "B1")!;
  expect(note.children.find(node => node.localName === "is")!.children[0]!.text).toBe("Review note");
  expect(warnings).not.toContain(warning);
});

it.each([
  '<externalBook r:id="rId1"><extLst><ext uri="urn:unsupported"/></extLst></externalBook>',
  '<externalBook r:id="rId1"/><extLst><ext uri="urn:unsupported"/></extLst>',
  '<externalBook r:id="rId1" unsupported="1"/>'
])("still warns when external-link payload is dropped: %s", async payload => {
  const parts = readZipArchiveEntries(original);
  parts.set("xl/externalLinks/externalLink0.xml", new TextEncoder().encode(
    `<externalLink xmlns="${ns}" xmlns:r="${rel}">${payload}</externalLink>`));
  const warnings: string[] = [];
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(parts)), context);
  const bytes = await createXlsxWriter("2008")(book, [], { ...context, diagnostic: async d => { warnings.push(d.message); } });
  const output = inspect(bytes);
  expect(output.externalBook.children.some(node => node.localName === "extLst")).toBe(false);
  expect(attribute(output.externalBook, "unsupported")).toBeUndefined();
  expect(warnings).toContain(warning);
});

it("warns when a minimal external link is no longer referenced or exported", async () => {
  const imported = await readXlsx(original, context);
  const book = { ...imported, sheets: [{ ...imported.sheets[0]!, cells: [] }] };
  const warnings: string[] = [];
  const bytes = await createXlsxWriter("2008")(book, [], { ...context, diagnostic: async d => { warnings.push(d.message); } });
  expect([...readZipArchiveEntries(bytes).keys()].some(path => path.includes("externalLink"))).toBe(false);
  expect(warnings).toContain(warning);
});
