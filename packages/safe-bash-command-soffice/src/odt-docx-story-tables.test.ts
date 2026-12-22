import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-story-tables.json" with {type: "json"};

const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-story-tables.zip", import.meta.url))));
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
const text = (node: XmlElement) => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("");

for (const sample of recorded.cases) it(`retains recorded WASM header/footer table structure: ${sample.name}`, async () => {
  const source = inputs.get(sample.name + ".odt")!;
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.docx"]);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    const story = parseXml(new TextDecoder().decode(parts.get(`word/${sample.story}1.xml`)));
    assert.deepEqual(story.children.map(n => n.localName), sample.order);
    assert.deepEqual(story.children.filter(n => n.localName === "p").map(text), sample.paragraphs);
    const tables = story.children.filter(n => n.localName === "tbl");
    assert.equal(tables.length, sample.rows.length ? 1 : 0);
    if (tables.length) {
      const table = tables[0]!;
      assert.deepEqual(table.children.filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc").map(cell => cell.children.filter(n => n.localName === "p").map(text))), sample.rows);
      assert.deepEqual(table.children.find(n => n.localName === "tblGrid")?.children.map(n => Number(attribute(n, "w"))), sample.grid);
      const properties = table.children.find(n => n.localName === "tblPr")!;
      assert.equal(Number(attribute(properties.children.find(n => n.localName === "tblW"), "w")), sample.grid.reduce((sum, width) => sum + width, 0));
      assert.equal(attribute(properties.children.find(n => n.localName === "tblLayout"), "type"), "fixed");
      assert.deepEqual(properties.children.find(n => n.localName === "tblCellMar")?.children.map(n => Number(attribute(n, "w"))), sample.padding);
      assert.deepEqual([...elements(table)].filter(n => n.localName === "tcW").map(n => Number(attribute(n, "w"))), sample.rows.flatMap(() => sample.grid));
    }
    for (const run of [...elements(story)].filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!;
      assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), sample.family);
      assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
      assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
    }
    const document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
    assert.deepEqual([...elements(document)].filter(n => n.localName === "p").map(text), ["Body marker", "Next paragraph"]);
    const margins = [...elements(document)].find(n => n.localName === "pgMar");
    for (const [side, twips] of Object.entries(sample.margins)) assert.equal(Number(attribute(margins, side)), twips, `${side} page margin`);
  } finally {await fs.destroy();}
});

function tableDocument(story: string, tableWidth = "300pt") {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
  return createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:body><office:text><text:h text:outline-level="1">Chapter</text:h><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}><office:automatic-styles>
      <style:style style:name="Table" style:family="table"><style:table-properties style:width="${tableWidth}"/></style:style>
      <style:style style:name="Narrow" style:family="table-column"><style:table-column-properties style:rel-column-width="1*"/></style:style>
      <style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:rel-column-width="2*"/></style:style>
      </office:automatic-styles><office:master-styles><style:master-page style:name="Standard"><style:header>${story}</style:header></style:master-page></office:master-styles></office:document-styles>`)
  });
}

it("retains unequal columns, repeated and empty cells, separate tables, paragraph breaks and fields through the file API", async () => {
  const table = `<table:table table:style-name="Table"><table:table-column table:style-name="Narrow"/><table:table-column table:style-name="Wide" table:number-columns-repeated="2"/>
    <table:table-row><table:table-cell><text:p>One<text:line-break/>Two</text:p><text:p>Three</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"><text:p><text:chapter text:display="name" text:outline-level="1">stale</text:chapter></text:p></table:table-cell></table:table-row>
    <table:table-row><table:table-cell/><table:table-cell><text:p><text:page-number>1</text:page-number></text:p></table:table-cell><table:table-cell/></table:table-row></table:table>`;
  const source = tableDocument(`<text:p>Before</text:p>${table}${table}<text:p>After</text:p>`);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const story = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/header1.xml")));
    assert.deepEqual(story.children.map(n => n.localName), ["p", "tbl", "tbl", "p"]);
    for (const table of story.children.filter(n => n.localName === "tbl")) {
      assert.deepEqual(table.children.find(n => n.localName === "tblGrid")?.children.map(n => Number(attribute(n, "w"))), [1200, 2400, 2400]);
      const rows = table.children.filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc"));
      assert.deepEqual(rows.map(cells => cells.map(cell => cell.children.filter(n => n.localName === "p").map(text))), [[["OneTwo", "Three"], ["Chapter"], ["Chapter"]], [[""], [""], [""]]]);
      assert.equal([...elements(table)].filter(n => n.localName === "br").length, 1);
      assert.equal(attribute([...elements(table)].find(n => n.localName === "fldSimple"), "instr")?.trim(), "PAGE");
      assert.equal([...elements(table)].filter(n => n.localName === "instrText" && n.text.trim().startsWith("STYLEREF")).length, 2);
    }
  } finally {await fs.destroy();}
});

it("keeps an automatic table grid within the available width when column rounding accumulates", async () => {
  const source = tableDocument(`<table:table><table:table-row><table:table-cell table:number-columns-repeated="17"><text:p>X</text:p></table:table-cell></table:table-row></table:table>`);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", source);
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const story = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/header1.xml")));
    const widths = [...elements(story)].filter(n => n.localName === "gridCol").map(n => Number(attribute(n, "w")));
    assert.equal(widths.length, 17);
    assert.equal(widths.reduce((sum, width) => sum + width, 0), 10080);
  } finally {await fs.destroy();}
});

for (const failure of ["nested", "merged", "columns", "height", "width", "cancellation", "output-limit"] as const)
it(`preserves source and previous destination on story-table ${failure}`, async () => {
  const cell = `<table:table-cell${failure === "columns" ? ' table:number-columns-repeated="64"' : failure === "merged" ? ' table:number-columns-spanned="2"' : ""}><text:p>A</text:p>${failure === "nested" ? "<table:table><table:table-row><table:table-cell><text:p>Nested</text:p></table:table-cell></table:table-row></table:table>" : ""}</table:table-cell>${failure === "merged" ? "<table:covered-table-cell/>" : ""}`;
  const source = tableDocument(`<table:table table:style-name="Table">${`<table:table-row>${cell}</table:table-row>`.repeat(failure === "height" ? 100 : 1)}</table:table>`, failure === "width" ? "600pt" : "300pt");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", source);
    await writeFuseFile(fs, "/input.docx", previous);
    const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation" || failure === "output-limit")
      await assert.rejects(operation, failure === "output-limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
