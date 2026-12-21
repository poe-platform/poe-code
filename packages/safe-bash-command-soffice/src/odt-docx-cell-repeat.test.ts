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
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-cell-repeat/${name}.odt`, import.meta.url)));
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
    return new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml"));
  } finally { await fs.destroy(); }
}
const rows = (document: string) => [...elements(parseXml(document))].filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc"));

// Exact inputs and saved table order recorded with @matbee/libreoffice-converter 2.7.2.
// Compact/expanded controls isolate repetition; existing geometry differences are independent.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]]) {
  for (const count of [2, 3]) it(`expands ${count} ODT cells with ${family} text and formatting`, async () => {
    const compact = await convert(await fixture(`${font}-${count}-compact`));
    assert.deepEqual(rows(compact).map(row => row.map(text)), [
      [...Array<string>(count).fill("Repeat"), "Tail"],
      Array.from({length: count + 1}, (_, i) => `Next${String.fromCharCode(65 + i)}`)
    ]);
    assert.equal(compact, await convert(await fixture(`${font}-${count}-expanded`)));
    for (const run of [...elements(parseXml(compact))].filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!;
      assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), family);
      assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
      assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
    }
  });
}
it("expands cells through the file API", async () => {
  assert.equal(await convert(await fixture("arial-3-compact"), true), await convert(await fixture("arial-3-expanded")));
});
it("keeps physical rows for ODT row repetition, matching the recorded Word import", async () => {
  assert.deepEqual(rows(await convert(await fixture("rows3-compact"))).map(row => row.map(text)), [["Left", "Right"], ["AfterLeft", "AfterRight"]]);
});

function repeated(count: number, columns = "") {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content><office:automatic-styles>
    <style:style style:name="Table" style:family="table"><style:table-properties style:width="360pt"/></style:style>
    <style:style style:name="Narrow" style:family="table-column"><style:table-column-properties style:column-width="72pt"/></style:style>
    <style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:column-width="144pt"/></style:style>
    </office:automatic-styles><office:body><office:text><table:table table:style-name="Table">${columns}<table:table-row>
    <table:table-cell table:number-columns-repeated="${count}"><text:p>Repeat</text:p></table:table-cell>
    <table:table-cell><text:p>Tail</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)});
}
for (const columns of ["", '<table:table-column table:style-name="Narrow"/><table:table-column table:style-name="Wide" table:number-columns-repeated="2"/>'])
it(`accounts for repeated cells in ${columns ? "unequal explicit" : "inferred"} column widths`, async () => {
  const document = await convert(repeated(2, columns));
  assert.deepEqual(rows(document).map(row => row.map(text)), [["Repeat", "Repeat", "Tail"]]);
  assert.deepEqual([...elements(parseXml(document))].filter(n => n.localName === "tcW").map(n => Number(attribute(n, "w"))), columns ? [1440, 2880, 2880] : [2400, 2400, 2400]);
});
for (const failure of ["repeat limit", "output limit", "cancel"] as const)
it(`cleans up and preserves prior output on repeated-cell ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = repeated(failure === "repeat limit" ? 64 : 3), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    let diagnostic = "";
    const reason = new Error("cancel repeated cells");
    const execute = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure === "repeat limit") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes("Unsupported ODT"), diagnostic);
    } else await assert.rejects(execute, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
