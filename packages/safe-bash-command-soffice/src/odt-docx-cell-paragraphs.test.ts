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
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-cell-paragraphs/${name}.odt`, import.meta.url)));
// Cell paragraph arrays recorded from saved DOCX by @matbee/libreoffice-converter 2.7.2.
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-cell-paragraphs/reference.json", import.meta.url), "utf8")) as Record<string, string[][][]>;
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
const rows = (document: XmlElement) => [...elements(document)].filter(n => n.localName === "tr").map(row => row.children.filter(n => n.localName === "tc"));
const paragraphs = (cell: XmlElement) => cell.children.filter(n => n.localName === "p");
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"]]) {
  for (const shape of ["left1x1", "left2x2", "right1x2"]) it(`retains distinct cell paragraphs (${font}, ${shape})`, async () => {
    const name = `${font}-${shape}`, document = await convert(await fixture(name));
    const nodes = [...elements(document)];
    assert.equal(nodes.filter(n => n.localName === "tbl").length, 1);
    assert.deepEqual(rows(document).map(row => row.map(cell => paragraphs(cell).map(text))), reference[name]);
    const body = nodes.find(n => n.localName === "body")!;
    assert.deepEqual(body.children.filter(n => n.localName === "p").map(text), ["DocStart", "DocEnd"]);
    assert.equal(nodes.filter(n => n.localName === "br").length, 0);
    for (const run of nodes.filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!;
      assert.equal(attribute(properties.children.find(n => n.localName === "rFonts"), "ascii"), family);
      assert.equal(attribute(properties.children.find(n => n.localName === "sz"), "val"), "36");
      assert.equal(attribute(properties.children.find(n => n.localName === "color"), "val"), "3466A3");
    }
  });
}
it("retains cell paragraphs through the file API", async () => {
  const document = await convert(await fixture("arial-left2x2"), true);
  assert.deepEqual(rows(document).map(row => row.map(cell => paragraphs(cell).map(text))), reference["arial-left2x2"]);
});

function unformatted() {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content><office:body><office:text><table:table><table:table-row>
    <table:table-cell table:number-columns-repeated="2"><text:p>Before</text:p><text:p/><text:p></text:p><text:h text:outline-level="2">Heading</text:h><text:p>After</text:p></table:table-cell>
    <table:table-cell/></table:table-row></table:table></office:text></office:body></office:document-content>`)});
}
it("preserves empty paragraphs, headings and repeated cells without run styles", async () => {
  const document = await convert(unformatted());
  const cells = rows(document)[0]!;
  assert.deepEqual(cells.map(cell => paragraphs(cell).map(text)), [["Before", "", "", "Heading", "After"], ["Before", "", "", "Heading", "After"], [""]]);
  for (const cell of cells.slice(0, 2)) {
    const heading = [...elements(paragraphs(cell)[3]!)].find(n => n.localName === "outlineLvl");
    assert.equal(attribute(heading, "val"), "1");
  }
});
for (const failure of ["output limit", "cancel"] as const) it(`preserves source and prior output on cell paragraph ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = unformatted(), previous = new TextEncoder().encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel cell paragraphs");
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
