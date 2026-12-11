import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./index.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 100000 } };
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const threaded = "http://schemas.microsoft.com/office/2017/10/relationships/";
const fixture = () => readFile(new URL("./fixtures/threaded-comments.xlsx", import.meta.url));
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const part = (parts: Map<string, Uint8Array>, name: string) => parseXml(new TextDecoder().decode(parts.get(name)!));
function linked(parts: Map<string, Uint8Array>, source: string, type: string): string[] {
  const slash = source.lastIndexOf("/"), rels = part(parts, source.slice(0, slash + 1) + "_rels/" + source.slice(slash + 1) + ".rels");
  return rels.children.filter(r => attribute(r, "Type") === type).map(r => {
    expect(attribute(r, "TargetMode")).not.toBe("External");
    const target = new URL(attribute(r, "Target")!, "https://package/" + source).pathname.slice(1);
    expect(parts.has(target), target).toBe(true);
    return target;
  });
}
function content(node: XmlElement): unknown {
  return { name: node.localName, namespace: node.namespace, attributes: Object.fromEntries(node.attributes
    .filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/").map(a => [a.namespace + ":" + a.localName, a.value])),
  text: node.text, children: node.children.map(content) };
}
function conversation(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), workbook = linked(parts, "", office + "officeDocument")[0]!;
  const persons = linked(parts, workbook, threaded + "person");
  const sheets = linked(parts, workbook, office + "worksheet");
  const comments = sheets.flatMap(sheet => linked(parts, sheet, threaded + "threadedComment"));
  expect(persons).toHaveLength(1);
  expect(comments).toHaveLength(sheets.length);
  const types = part(parts, "[Content_Types].xml");
  for (const [names, type] of [[persons, "person"], [comments, "threadedcomments"]] as const) for (const name of names) {
    expect(attribute(types.children.find(n => attribute(n, "PartName") === "/" + name)!, "ContentType"))
      .toBe(`application/vnd.ms-excel.${type}+xml`);
  }
  return { persons: persons.map(name => content(part(parts, name))), comments: comments.map(name => content(part(parts, name))) };
}
for (const edition of ["2006", "2008"] as const) for (const edit of [false, true]) {
  it(`retains threaded messages, authors and legacy notes through repeated ${edition} saves (edit=${edit})`, async () => {
    const original = await fixture(), expected = conversation(original);
    expect(part(readZipArchiveEntries(original), "xl/threadedComments/threadedComment1.xml").children).toHaveLength(2);
    const book = await readXlsx(original, context);
    const input = edit ? { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [...sheet.cells,
      { row: 0, column: 1, value: { kind: "number" as const, value: 42 } },
      { row: 1, column: 1, value: { kind: "number" as const, value: 84 }, formula: "=B1*2", cachedResult: { kind: "number" as const, value: 84 } }
    ] })) } : book;
    let current = input;
    for (let pass = 0; pass < 2; pass++) {
      const diagnostics: string[] = [];
      const bytes = await createXlsxWriter(edition)(current, [], { ...context, diagnostic: async d => { diagnostics.push(d.message); } });
      expect(conversation(bytes)).toEqual(expected);
      current = await readXlsx(bytes, context);
      const values = (value: typeof book) => value.sheets[0]!.cells.map(({ row, column, value, formula, cachedResult }) => ({ row, column, value, formula, cachedResult }));
      expect(values(current)).toEqual(values(input));
      expect(current.properties).toEqual(input.properties);
      const notes = (value: typeof book) => metadataNode(value.sheets[0]!.unsupportedRecords?.find(r => r.kind === "Objects")?.data)?.children.map(node => ({
        ref: node.attributes.ObjectBound, author: node.attributes.Author, text: node.attributes.Text }));
      expect(notes(current)).toEqual(notes(input));
      expect(diagnostics.filter(message => message.includes("ThreadedComments") || message.includes("personList"))).toEqual([]);
    }
  });
}
it("resolves renamed thread/person parts and writes a conversation for each worksheet", async () => {
  const parts = readZipArchiveEntries(await fixture()), encoder = new TextEncoder(), decoder = new TextDecoder();
  for (const [before, after] of [["xl/threadedComments/threadedComment1.xml", "xl/threadedComments/discussion.xml"], ["xl/persons/person.xml", "xl/persons/authors.xml"]]) {
    parts.set(after!, parts.get(before!)!); parts.delete(before!);
    for (const [name, bytes] of parts) if (name.endsWith(".rels") || name === "[Content_Types].xml")
      parts.set(name, encoder.encode(decoder.decode(bytes).split(before!.slice(3)).join(after!.slice(3))));
  }
  const original = createStoredZipArchive(Object.fromEntries(parts)), expected = conversation(original);
  const book = await readXlsx(original, context);
  const sheet = book.sheets[0]!;
  const bytes = await createXlsxWriter("2008")({ ...book, sheets: [sheet, { ...sheet, id: "copy", name: "Copy" }] }, [], context);
  expect(conversation(bytes)).toEqual({ persons: expected.persons, comments: [expected.comments[0], expected.comments[0]] });
});

for (const recalc of [false, true]) it(`retains the conversation through public streaming conversion (recalc=${recalc})`, async () => {
  const original = await fixture(), chunks: Uint8Array[] = [];
  const engine = createEngine({ workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384 },
    codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx, readSource: readXlsx,
      readWorkbookSource: (source, context) => readXlsx(source, context, true),
      write: createXlsxWriter("2008"), writeStream: createXlsxStreamWriter("2008"), writeWorkbookSource: createXlsxStreamWriter("2008") }] });
  try {
    await engine.convert({ input: { kind: "stream", source: [original] }, importType: "xlsx", exportType: "xlsx", recalc,
      destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } } }, { signal: context.signal });
    expect(conversation(Buffer.concat(chunks))).toEqual(conversation(original));
  } finally { await engine.dispose(); }
});
for (const name of ["threadedComments/threadedComment1.xml", "persons/person.xml"]) {
  it(`rejects unretained dependencies of ${name}`, async () => {
    const parts = readZipArchiveEntries(await fixture()), slash = name.lastIndexOf("/");
    parts.set("xl/" + name.slice(0, slash + 1) + "_rels/" + name.slice(slash + 1) + ".rels", new TextEncoder().encode(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="extra" Type="urn:extra" Target="extra.xml"/></Relationships>'));
    await expect(readXlsx(createStoredZipArchive(Object.fromEntries(parts)), context)).rejects.toThrow("threaded comment");
  });
}
