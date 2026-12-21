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
const text = (node: XmlElement) => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("");
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-nested-tables/${name}.odt`, import.meta.url)));
// Recursive cell blocks recorded from saved DOCX by @matbee/libreoffice-converter 2.7.2.
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-nested-tables/reference.json", import.meta.url), "utf8")) as Record<string, unknown[]>;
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
function blocks(parent: XmlElement): unknown[] {
  return parent.children.filter(n => n.localName === "p" || n.localName === "tbl").map(node => node.localName === "p" ? text(node) :
    node.children.filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc").map(blocks)));
}
for (const name of Object.keys(reference)) it(`retains nested cell blocks (${name})`, async () => {
  const document = await convert(await fixture(name));
  const nodes = [...elements(document)];
  assert.equal(nodes.filter(n => n.localName === "tbl").length, 2);
  assert.deepEqual(blocks(nodes.find(n => n.localName === "body")!), reference[name]);
});
it("retains nested cell blocks through the file API", async () => {
  const document = await convert(await fixture("arial-left2x2"), true);
  assert.deepEqual(blocks([...elements(document)].find(n => n.localName === "body")!), reference["arial-left2x2"]);
});

function terminalTables() {
  const inner = "<table:table><table:table-row><table:table-cell><text:p>Inner</text:p></table:table-cell></table:table-row></table:table>";
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content><office:body><office:text><table:table><table:table-row>
    <table:table-cell table:number-columns-repeated="2"><text:p>Before</text:p><table:table><table:table-row><table:table-cell>${inner}</table:table-cell></table:table-row></table:table><table:table/></table:table-cell>
    <table:table-cell><text:p>Neighbor</text:p></table:table-cell></table:table-row></table:table><text:p>End</text:p></office:text></office:body></office:document-content>`)});
}
it("keeps deeper terminal tables and repeated cells without run styles", async () => {
  const document = await convert(terminalTables());
  const nested = [[[[[["Inner"]]], ""]]];
  assert.deepEqual(blocks([...elements(document)].find(n => n.localName === "body")!), [
    [[["Before", nested, ""], ["Before", nested, ""], ["Neighbor"]]], "End"
  ]);
  for (const cell of [...elements(document)].filter(n => n.localName === "tc")) assert.equal(cell.children.at(-1)?.localName, "p");
});
for (const failure of ["output limit", "cancel"] as const) it(`preserves source and prior output on nested table ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = terminalTables(), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel nested tables");
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
