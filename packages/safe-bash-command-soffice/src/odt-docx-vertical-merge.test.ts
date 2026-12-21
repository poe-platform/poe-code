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
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-vertical-merge/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; grid: number[]; rows: {text: string; span: number; width: number; merge: string | null}[][]}[];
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
function rows(nodes: XmlElement[]) {
  return nodes.filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc").map(cell => {
    const properties = cell.children.find(n => n.localName === "tcPr");
    const merge = properties?.children.find(n => n.localName === "vMerge");
    return {
      text: [...elements(cell)].filter(n => n.localName === "t").map(n => n.text).join(""),
      span: Number(attribute(properties?.children.find(n => n.localName === "gridSpan"), "val") ?? 1),
      width: Number(attribute(properties?.children.find(n => n.localName === "tcW"), "w")),
      merge: merge ? attribute(merge, "val") ?? "continue" : null
    };
  }));
}

// Exact saved inputs and DOCX properties from @matbee/libreoffice-converter 2.7.2.
for (const expected of reference.cases) it(`preserves vertical ODT cell merges (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-vertical-merge/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const nodes = [...elements(await convert(input))];
  assert.deepEqual(rows(nodes), expected.rows);
  assert.deepEqual(nodes.filter(n => n.localName === "gridCol").map(n => Number(attribute(n, "w"))), expected.grid);
  assert.equal(nodes.filter(n => n.localName === "tbl").length, 1);
  for (const row of rows(nodes)) assert.equal(row.reduce((sum, cell) => sum + cell.span, 0), 3);
  const words = nodes.filter(n => n.localName === "t").map(n => n.text).join(" ").split(" ").filter(Boolean);
  assert.deepEqual(words, ["Before", ...expected.rows.flat().flatMap(cell => cell.text.split(" ").filter(Boolean)), "After"]);
  for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
    const properties = run.children.find(n => n.localName === "rPr")!;
    assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), expected.font);
    assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
    assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
  }
});
it("preserves vertical cell merges through the file API", async () => {
  const expected = reference.cases.find(c => c.id === "odt-docx-cell-merge-arial-combined2x2")!;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-vertical-merge/${expected.id}.odt`, import.meta.url)));
  assert.deepEqual(rows([...elements(await convert(input, true))]), expected.rows);
});

function tableDocument(body: string, fixed = true) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content>
    <office:automatic-styles>
      <style:style style:name="Table" style:family="table">${fixed ? '<style:table-properties style:width="100pt"/>' : ""}</style:style>
      ${[10, 20, 70].map(width => `<style:style style:name="C${width}" style:family="table-column"><style:table-column-properties style:column-width="${width}pt"/></style:style>`).join("")}
    </office:automatic-styles><office:body><office:text><table:table table:style-name="Table">
      ${[10, 20, 70].map(width => `<table:table-column table:style-name="C${width}"/>`).join("")}
      ${body}</table:table></office:text></office:body></office:document-content>`)});
}
it("retains unequal widths, empty anchors and adjacent merges without run formatting", async () => {
  const input = tableDocument(`<table:table-row>
    <table:table-cell table:number-rows-spanned="2" table:number-columns-spanned="2"/><table:covered-table-cell/>
    <table:table-cell table:number-rows-spanned="2"><text:p>Right</text:p></table:table-cell></table:table-row>
    <table:table-row><table:covered-table-cell></table:covered-table-cell><table:covered-table-cell/><table:covered-table-cell/></table:table-row>
    <table:table-row><table:table-cell/><table:table-cell><text:p>Middle</text:p></table:table-cell><table:table-cell/></table:table-row>`);
  assert.deepEqual(rows([...elements(await convert(input))]), [
    [{text: "", span: 2, width: 600, merge: "restart"}, {text: "Right", span: 1, width: 1400, merge: "restart"}],
    [{text: "", span: 2, width: 600, merge: "continue"}, {text: "", span: 1, width: 1400, merge: "continue"}],
    [{text: "", span: 1, width: 200, merge: null}, {text: "Middle", span: 1, width: 400, merge: null}, {text: "", span: 1, width: 1400, merge: null}]
  ]);
});
it("retains vertical merges without imposing an unauthored fixed width", async () => {
  const nodes = [...elements(await convert(tableDocument(`<table:table-row><table:table-cell table:number-rows-spanned="2"><text:p>Anchor</text:p></table:table-cell></table:table-row>
    <table:table-row><table:covered-table-cell/></table:table-row>`, false)))];
  assert.deepEqual(nodes.filter(n => n.localName === "vMerge").map(n => attribute(n, "val")), ["restart", "continue"]);
  assert.equal(nodes.filter(n => ["tblW", "tblGrid", "tcW"].includes(n.localName)).length, 0);
});
const invalidTables = [
  ...["0", "1.5", "invalid", "9007199254740991", "3"].map(span => ({name: `row span ${span}`, body:
    `<table:table-row><table:table-cell table:number-rows-spanned="${span}"><text:p>Anchor</text:p></table:table-cell></table:table-row><table:table-row><table:covered-table-cell/></table:table-row>`})),
  {name: "orphan covered cell", body: '<table:table-row><table:covered-table-cell/></table:table-row>'},
  {name: "overlapping merge", body: '<table:table-row><table:table-cell table:number-rows-spanned="2"/></table:table-row><table:table-row><table:table-cell/></table:table-row>'},
  {name: "missing covered column", body: '<table:table-row><table:table-cell/><table:table-cell table:number-rows-spanned="2"/></table:table-row><table:table-row><table:table-cell/></table:table-row>'}
];
for (const {name, body} of invalidTables) it(`rejects ${name} atomically`, async () => {
  const input = tableDocument(body), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("ODT"), diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
