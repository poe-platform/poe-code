import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const text = (node: XmlElement) => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("");
const headers = (table: XmlElement) => table.children.filter(n => n.localName === "tr").flatMap((row, index) =>
  row.children.some(n => n.localName === "trPr" && n.children.some(n => n.localName === "tblHeader")) ? [index] : []);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-table-header/${name}.odt`, import.meta.url)));
// Saved DOCX flags and page-two labels recorded with @matbee/libreoffice-converter 2.7.2.
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-table-header/reference.json", import.meta.url), "utf8")) as Record<string, {headerIndices: number[]; page2RepeatedLabels: string[]}>;
async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.docx"]);
    const bytes = await readFuseFile(fs, "/output/input.docx");
    return {bytes, document: parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")))};
  } finally { await fs.destroy(); }
}
for (const [name, expected] of Object.entries(reference)) it(`preserves repeating header rows (${name})`, async () => {
  const {document, bytes} = await convert(await fixture(name));
  const tables = [...elements(document)].filter(n => n.localName === "tbl");
  assert.equal(tables.length, 1);
  assert.deepEqual(headers(tables[0]!), expected.headerIndices);
  const rows = tables[0]!.children.filter(n => n.localName === "tr");
  assert.deepEqual(rows.map(row => row.children.filter(n => n.localName === "tc").map(text)), [
    ["H1Left", "H1Right"], ["H2Left", "H2Right"],
    ...Array.from({length: 40}, (_, i) => ["Body", "Value"].map(prefix => `${prefix}${String(i + 1).padStart(2, "0")}`))
  ]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/saved.docx", bytes);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/saved.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/saved.pdf"));
    assert.equal(pdf.pageCount, 2);
    const page2 = pdf.getPage(1).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
    for (const label of ["H1Left", "H1Right", "H2Left", "H2Right"]) assert.equal(page2.includes(label), expected.page2RepeatedLabels.includes(label), label);
  } finally { await fs.destroy(); }
});
it("preserves two header rows through the file API", async () => {
  const {document} = await convert(await fixture("odt-docx-table-header-arial-headers2"), true);
  assert.deepEqual(headers([...elements(document)].find(n => n.localName === "tbl")!), [0, 1]);
});
it("scopes header rows to their own table and retains row height", async () => {
  const row = (label: string, body = `<text:p>${label}</text:p>`) => `<table:table-row table:style-name="Tall"><table:table-cell>${body}</table:table-cell></table:table-row>`;
  const inner = `<table:table><table:table-header-rows>${row("InnerHeader")}</table:table-header-rows>${row("InnerBody")}</table:table>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:automatic-styles><style:style style:name="Tall" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style></office:automatic-styles><office:body><office:text>
    <table:table><table:table-header-rows>${row("OuterHeader", `<text:p>OuterHeader</text:p>${inner}`)}</table:table-header-rows>${row("OuterBody")}</table:table>
    <table:table><table:table-header-rows/>${row("NoHeader")}</table:table>
    </office:text></office:body></office:document-content>`)});
  const {document} = await convert(input);
  const nodes = [...elements(document)], tables = nodes.filter(n => n.localName === "tbl");
  assert.deepEqual(tables.map(headers), [[0], [0], []]);
  for (const row of tables[0]!.children.filter(n => n.localName === "tr")) {
    const properties = row.children.filter(n => n.localName === "trPr");
    assert.equal(properties.length, 1);
    const height = properties[0]!.children.find(n => n.localName === "trHeight")!;
    assert.ok(height, text(row));
    assert.equal(height.attributes.find(a => a.localName === "val")?.value, "600");
  }
});
