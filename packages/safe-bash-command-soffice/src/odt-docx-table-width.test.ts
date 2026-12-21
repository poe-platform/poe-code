import assert from "node:assert/strict";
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
const text = (node: XmlElement) => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("");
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
function geometry(document: XmlElement, width: number) {
  const nodes = [...elements(document)];
  const table = nodes.find(n => n.localName === "tbl")!;
  assert.equal(nodes.filter(n => n.localName === "tbl").length, 1);
  const properties = table.children.find(n => n.localName === "tblPr")!;
  const preferred = properties?.children.find(n => n.localName === "tblW");
  assert.equal(attribute(preferred, "w"), String(width * 20), "authored total width in twips");
  assert.equal(attribute(preferred, "type"), "dxa");
  assert.equal(attribute(properties.children.find(n => n.localName === "tblLayout"), "type"), "fixed");
  assert.deepEqual(table.children.find(n => n.localName === "tblGrid")?.children.map(n => Number(attribute(n, "w"))), [width * 10, width * 10]);
  assert.deepEqual(nodes.filter(n => n.localName === "tcW").map(n => [attribute(n, "type"), Number(attribute(n, "w"))]), Array.from({length: 4}, () => ["dxa", width * 10]));
  assert.deepEqual(table.children.filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc").map(text)), [["Alpha", "Beta"], ["Gamma", "Delta"]]);
  assert.equal(text(document), "BeforeAlphaBetaGammaDeltaAfter");
}

// Exact ODT inputs and saved-DOCX widths recorded with @matbee/libreoffice-converter 2.7.2.
// Padding is independent of these widths; these assertions do not claim pixel parity.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]]) {
  for (const width of [240, 360, 480, 504]) it(`retains authored ${width}pt ODT table width (${font})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-table-width/${font}-width${width}-equal.odt`, import.meta.url)));
    const document = await convert(input);
    geometry(document, width);
    for (const run of [...elements(document)].filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!;
      assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), family);
      assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
      assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
    }
  });
  it(`leaves unauthored table widths unconstrained (${font})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-table-width/${font}-auto.odt`, import.meta.url)));
    const document = await convert(input);
    // The recorded auto grid is 5039/5041, not the authored 5040/5040.
    // Do not turn an implicit layout into a fixed equal-column table.
    assert.equal([...elements(document)].filter(n => ["tblW", "tblGrid", "tcW"].includes(n.localName)).length, 0);
    assert.equal(text(document), "BeforeAlphaBetaGammaDeltaAfter");
  });
}
it("retains alternate-prefix table widths through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-table-width/alternate.odt", import.meta.url)));
  geometry(await convert(input, true), 360);
});

function styledTable(properties: string, columns = "", parent = "") {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles><style:style style:name="Parent" style:family="table"><style:table-properties style:width="360pt"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Table" style:family="table" ${parent}>${properties}</style:style><style:style style:name="Column" style:family="table-column"><style:table-column-properties style:rel-column-width="1*"/></style:style></office:automatic-styles><office:body><office:text><text:p>Before</text:p><table:table table:style-name="Table">${columns}<table:table-row><table:table-cell><text:p>Alpha</text:p></table:table-cell><table:table-cell><text:p>Beta</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Gamma</text:p></table:table-cell><table:table-cell><text:p>Delta</text:p></table:table-cell></table:table-row></table:table><text:p>After</text:p></office:text></office:body></office:document-content>`)
  });
}
for (const columns of ["", '<table:table-column table:style-name="Column" table:number-columns-repeated="2"/>'])
it(`resolves common parent widths with ${columns ? "relative" : "implicit"} columns`, async () => {
  geometry(await convert(styledTable("", columns, 'style:parent-style-name="Parent"')), 360);
  geometry(await convert(styledTable('<style:table-properties style:width="240pt"/>', columns, 'style:parent-style-name="Parent"')), 240);
});

for (const failure of ["invalid width", "cycle", "column limit", "output limit", "cancel"] as const)
it(`preserves input and prior output on table ${failure}`, async () => {
  const input = styledTable(`<style:table-properties style:width="${failure === "invalid width" ? "-1" : "360"}pt"/>`,
    failure === "column limit" ? '<table:table-column table:number-columns-repeated="64"/>' : "", failure === "cycle" ? 'style:parent-style-name="Table"' : "");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel table conversion");
    let diagnostic = "";
    const execute = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure === "cancel" || failure === "output limit") await assert.rejects(execute, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    else {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes(failure === "cycle" ? "Cyclic ODT style inheritance" : failure === "column limit" ? "Unsupported ODT table grid" : "Invalid ODT table width"), diagnostic);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
