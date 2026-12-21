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
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-exact-row-height/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; heights: {val: string; hRule: string}[]}[];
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

// Unmodified ODT inputs and saved DOCX properties recorded with @matbee/libreoffice-converter 2.7.2.
// Exact 36pt rows clip overflow on reread; every word must remain in the saved document.
for (const expected of reference.cases) it(`preserves ODT row geometry (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-exact-row-height/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const nodes = [...elements(await convert(input))];
  assert.equal(nodes.filter(n => n.localName === "tr").length, 2);
  assert.equal(nodes.filter(n => n.localName === "tc").length, 4);
  assert.deepEqual(nodes.filter(n => n.localName === "trHeight").map(n => ({val: attribute(n, "val"), hRule: attribute(n, "hRule")})), expected.heights);
  const words = nodes.filter(n => n.localName === "t").map(n => n.text).join(" ").split(" ").filter(Boolean);
  assert.deepEqual(words, ["Before", ...["A1", "B1", "A2", "B2"].flatMap(cell => [cell, "alpha", "beta", "gamma."]), "After"]);
  assert.equal(nodes.filter(n => n.localName === "br").length, expected.id.includes("multiline") ? 4 : 0);
  const family = expected.id.startsWith("arial") ? "Arial" : expected.id.startsWith("times") ? "Times New Roman" : "Courier New";
  for (const run of nodes.filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"))) {
    const properties = run.children.find(n => n.localName === "rPr")!;
    assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), family);
    assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
    assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
  }
});
it("preserves exact row heights through the file API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-exact-row-height/arial-short-exact72.odt", import.meta.url)));
  assert.deepEqual([...elements(await convert(input, true))].filter(n => n.localName === "trHeight").map(n => [attribute(n, "val"), attribute(n, "hRule")]), [["1440", "exact"], ["1440", "exact"]]);
});

function styledRows(height = "1in", parent = "Parent") {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "styles.xml": encode('<office:document-styles><office:styles><style:style style:name="Parent" style:family="table-row"><style:table-row-properties style:row-height="36pt"/></style:style></office:styles></office:document-styles>'),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Row" style:family="table-row" style:parent-style-name="${parent}"><style:table-row-properties style:row-height="${height}"/></style:style><style:style style:name="Inherited" style:family="table-row" style:parent-style-name="Parent"/></office:automatic-styles><office:body><office:text><table:table><table:table-row table:style-name="Row"><table:table-cell><text:p>First</text:p></table:table-cell></table:table-row><table:table-row table:style-name="Inherited"><table:table-cell><text:p>Second</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Automatic</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)
  });
}
it("resolves each row independently of table widths and inherited heights", async () => {
  const rows = [...elements(await convert(styledRows()))].filter(n => n.localName === "tr");
  assert.deepEqual(rows.map(row => [...elements(row)].filter(n => n.localName === "trHeight").map(n => [attribute(n, "val"), attribute(n, "hRule")])), [[["1440", "exact"]], [["720", "exact"]], []]);
});
for (const failure of ["invalid height", "cycle", "output limit", "cancel"] as const)
it(`preserves input and prior output on row ${failure}`, async () => {
  const input = styledRows(failure === "invalid height" ? "-1pt" : "72pt", failure === "cycle" ? "Row" : "Parent");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel row conversion");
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
      assert.ok(diagnostic.includes(failure === "cycle" ? "Cyclic ODT style inheritance" : "Invalid ODT row height"), diagnostic);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
