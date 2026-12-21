import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-table-align/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; width: number; alignment: string}[];
};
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
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml")));
  } finally { await fs.destroy(); }
}

// Exact inputs and table properties recorded with @matbee/libreoffice-converter 2.7.2.
// Saved-DOCX rereads shift half-width center/right tables 126/252pt relative to
// their own left controls. Full-width tables retain justification without shifting.
for (const expected of reference.cases) it(`preserves horizontal table alignment (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-table-align/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const nodes = [...elements(await convert(input))];
  const tables = nodes.filter(n => n.localName === "tbl");
  assert.equal(tables.length, 1);
  const table = tables[0]!;
  const properties = table.children.filter(n => n.localName === "tblPr");
  assert.equal(properties.length, 1);
  assert.deepEqual(properties[0]!.children.filter(n => n.localName === "jc").map(n => attribute(n, "val")), [expected.alignment]);
  assert.equal(attribute(properties[0]!.children.find(n => n.localName === "tblW"), "w"), String(expected.width * 20));
  assert.deepEqual(table.children.find(n => n.localName === "tblGrid")?.children.map(n => attribute(n, "w")), [String(expected.width * 10), String(expected.width * 10)]);
  assert.deepEqual(nodes.filter(n => n.localName === "tcW").map(n => attribute(n, "w")), Array(4).fill(String(expected.width * 10)));
  assert.deepEqual(table.children.filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc").map(cell => [...elements(cell)].filter(n => n.localName === "t").map(n => n.text).join(""))), [["Alpha", "Beta"], ["Gamma", "Delta"]]);
  assert.deepEqual(nodes.filter(n => n.localName === "t").map(n => n.text), ["DocStart", "Alpha", "Beta", "Gamma", "Delta", "DocEnd"]);
  assert.ok(nodes.filter(n => n.localName === "pPr").every(p => p.children.every(n => n.localName !== "jc" || attribute(n, "val") === "left")));
  for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
    const properties = run.children.find(n => n.localName === "rPr")!;
    assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), expected.font);
    assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
    assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
  }
  const page = nodes.find(n => n.localName === "pgSz");
  assert.equal(attribute(page, "w"), "12240"); assert.equal(attribute(page, "h"), "15840");
  const margins = nodes.find(n => n.localName === "pgMar");
  for (const edge of ["top", "bottom", "left", "right"]) assert.equal(attribute(margins, edge), "1080");
});

it("inherits table alignment, allows left overrides, and leaves implicit widths automatic through the file API", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "styles.xml": encode('<office:document-styles><office:styles><style:style style:name="Parent" style:family="table"><style:table-properties table:align="right"/></style:style></office:styles></office:document-styles>'),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Inherited" style:family="table" style:parent-style-name="Parent"/><style:style style:name="Left" style:family="table" style:parent-style-name="Parent"><style:table-properties table:align="left" style:width="252pt"/></style:style></office:automatic-styles><office:body><office:text>${["Inherited", "Left", ""].map(style => `<table:table table:style-name="${style}"><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table>`).join("")}</office:text></office:body></office:document-content>`)
  });
  const tables = [...elements(await convert(input, true))].filter(n => n.localName === "tbl");
  assert.deepEqual(tables.map(table => table.children.filter(n => n.localName === "tblPr").flatMap(p => p.children.filter(n => n.localName === "jc").map(n => attribute(n, "val")))), [["right"], ["left"], []]);
  assert.deepEqual(tables.map(table => [...elements(table)].filter(n => n.localName === "tblW").map(n => attribute(n, "w"))), [[], ["5040"], []]);
  assert.deepEqual(tables.map(table => table.children.filter(n => n.localName === "tblPr").length), [1, 1, 0]);
});
