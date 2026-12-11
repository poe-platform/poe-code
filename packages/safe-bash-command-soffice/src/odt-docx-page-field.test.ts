import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
async function convert(source: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem(), original = source.slice();
  await writeFuseFile(fs, "/input.odt", source);
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml"))))];
}
for (const route of ["command", "file"] as const) {
  it(`retains the supplied stale page cache as an editable PAGE field (${route})`, async () => {
    const nodes = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-body-page.odt", import.meta.url))), route);
    const fields = nodes.filter(node => node.localName === "fldSimple");
    assert.equal(fields.length, 1);
    assert.equal(attribute(fields[0]!, "instr")?.trim(), "PAGE");
    assert.equal(attribute(fields[0]!, "dirty"), "true");
    assert.deepEqual([...elements(fields[0]!)].filter(n => n.localName === "t").map(n => n.text), ["99"]);
  });
  it(`retains separate fields in headings, nested spans and table cells (${route})`, async () => {
    const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text><text:h>Page:<text:page-number>99</text:page-number></text:h><text:p>Page:<text:span><text:page-number text:select-page="current">98</text:page-number></text:span> after</text:p><table:table><table:table-row><table:table-cell><text:p>Page:<text:page-number/></text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`)});
    const nodes = await convert(source, route);
    const fields = nodes.filter(node => node.localName === "fldSimple");
    assert.equal(fields.length, 3);
    assert.ok(fields.every(field => attribute(field, "instr")?.trim() === "PAGE"));
    assert.deepEqual(fields.map(field => [...elements(field)].filter(n => n.localName === "t").map(n => n.text).join("")), ["99", "98", ""]);
    assert.ok(nodes.some(node => node.localName === "t" && node.text === " after"));
  });
}

it("preserves number-format switches without treating adjacent or adjusted pages as current", async () => {
  const fields = ['style:num-format="i"', 'style:num-format="I"', 'style:num-format="a"', 'style:num-format="A"', 'text:select-page="next"', 'text:page-adjust="1"'];
  const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"><office:body><office:text><text:p>${fields.map(attributes => `<text:page-number ${attributes}>99</text:page-number>`).join("")}</text:p></office:text></office:body></office:document-content>`)});
  const nodes = await convert(source, "command");
  assert.deepEqual(nodes.filter(n => n.localName === "fldSimple").map(n => attribute(n, "instr")?.trim()), ["roman", "ROMAN", "alphabetic", "ALPHABETIC"].map(format => `PAGE \\* ${format}`));
  assert.equal(nodes.filter(n => n.localName === "t" && n.text === "99").length, 6);
});

it("retains every field in the four-page WASM pagination fixture", async () => {
  // LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) reopens
  // this exported DOCX as four pages, displaying Page:1 through Page:4.
  const paragraph = '<text:p>Page:<text:page-number text:select-page="current">99</text:page-number></text:p>';
  const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${paragraph.repeat(180)}</office:text></office:body></office:document-content>`)});
  const nodes = await convert(source, "command");
  const fields = nodes.filter(n => n.localName === "fldSimple");
  assert.equal(fields.length, 180);
  for (const field of fields) {
    assert.equal(attribute(field, "instr")?.trim(), "PAGE");
    assert.deepEqual([...elements(field)].filter(n => n.localName === "t").map(n => n.text), ["99"]);
  }
});
