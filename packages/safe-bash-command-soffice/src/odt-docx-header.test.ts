import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const attribute = (node: XmlElement, name: string) => node.attributes.find(value => value.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function document(selection: string, header: string | undefined) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : selection === "explicit" ? 'style:master-page-name="Selected"' : ""}/></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">ROUNDTRIP marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:master-styles>${(selection === "default" ? ["Selected", "Other"] : ["Other", "Selected"]).map(name => `<style:master-page style:name="${name}">${name === "Other" ? '<style:header><text:p>WRONG HEADER</text:p></style:header>' : header === undefined ? "" : `<style:header><text:p>${header}</text:p></style:header>`}</style:master-page>`).join("")}</office:master-styles></office:document-styles>`)
  });
}
function inspect(output: Uint8Array, expected: string | undefined) {
  const parts = readZipArchiveEntries(output);
  const xml = (path: string) => {
    assert.ok(parts.has(path), `missing ${path}`);
    return parseXml(new TextDecoder().decode(parts.get(path)));
  };
  const body = [...elements(xml("word/document.xml"))];
  assert.deepEqual(body.filter(node => node.localName === "t").map(node => node.text), ["ROUNDTRIP marker"]);
  const references = body.filter(node => node.localName === "headerReference");
  const contentTypes = xml("[Content_Types].xml").children.filter(node => attribute(node, "ContentType")?.endsWith(".header+xml"));
  if (expected === undefined) {
    assert.equal(references.length, 0);
    assert.equal(contentTypes.length, 0);
    assert.ok(![...parts.keys()].some(name => name.startsWith("word/header")));
    return;
  }
  assert.equal(references.length, 1);
  const reference = references[0]!;
  assert.equal(attribute(reference, "type"), "default");
  assert.ok(body.find(node => node.localName === "sectPr")?.children.includes(reference));
  const relationship = xml("word/_rels/document.xml.rels").children.find(node => attribute(node, "Id") === attribute(reference, "id"));
  assert.ok(relationship);
  assert.equal(attribute(relationship, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header");
  const path = `word/${attribute(relationship, "Target")}`;
  assert.equal(contentTypes.length, 1);
  assert.equal(attribute(contentTypes[0]!, "PartName"), `/${path}`);
  const header = xml(path);
  assert.equal(header.localName, "hdr");
  assert.equal([...elements(header)].filter(node => node.localName === "t").map(node => node.text).join(""), expected);
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  return readFuseFile(fs, "/input.docx");
}
for (const route of ["command", "file"] as const) {
  it(`preserves the attached ODT header in its own DOCX part (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-header.odt", import.meta.url)));
    inspect(await convert(input, route), "HEADER preserved");
  });
  it(`keeps header and image relationships together in DOCX (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-images/input.odt", import.meta.url)));
    const entries = Object.fromEntries(readZipArchiveEntries(input));
    entries["styles.xml"] = readZipArchiveEntries(document("default", "HEADER preserved")).get("styles.xml")!;
    const output = await convert(createStoredZipArchive(entries), route);
    inspect(output, "HEADER preserved");
    const parts = readZipArchiveEntries(output);
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).children;
    assert.equal(relationships.length, 2);
    const image = relationships.find(node => attribute(node, "Type")?.endsWith("/image"));
    assert.ok(image);
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), Object.entries(entries).find(([name]) => name.startsWith("Pictures/"))![1]);
    const body = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.equal(attribute(body.find(node => node.localName === "blip")!, "embed"), attribute(image, "Id"));
  });
  for (const selection of ["default", "explicit", "inherited"]) it(`exports only the ${selection} master-page header to DOCX (${route})`, async () => {
    inspect(await convert(document(selection, "Héader &amp; &lt;保留&gt; <text:span>🙂</text:span>"), route), "Héader & <保留> 🙂");
  });
  it(`does not borrow an unselected header for DOCX (${route})`, async () => {
    inspect(await convert(document("explicit", undefined), route), undefined);
  });
  it(`exports DOCX without styles.xml (${route})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document("default", "HEADER")));
    delete entries["styles.xml"];
    inspect(await convert(createStoredZipArchive(entries), route), undefined);
  });
}
for (const mode of ["cancel", "output-limit", "header-limit"] as const) it(`preserves source and destination on ODT header DOCX ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel header conversion");
  const source = document("inherited", mode === "header-limit" ? "large header ".repeat(3000) : "HEADER preserved"), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.docx", previous);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (mode === "header-limit") assert.equal((await operation).exitCode, 1);
  else await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
});
