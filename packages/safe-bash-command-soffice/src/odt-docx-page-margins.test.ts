import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(margins: string, selection: "default" | "explicit" | "inherited" = "default", header = false, defaults = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : selection === "explicit" ? 'style:master-page-name="Selected"' : ""}/></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">ODT marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/>${defaults ? `<style:default-page-layout><style:page-layout-properties ${defaults}/></style:default-page-layout>` : ""}</office:styles><office:automatic-styles><style:page-layout style:name="Wrong"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="3in"/></style:page-layout><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="10in" fo:page-height="8in" ${margins}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="${selection === "default" ? "Layout" : "Wrong"}">${header && selection === "default" ? "<style:header><text:p>Header marker</text:p></style:header>" : ""}</style:master-page><style:master-page style:name="Selected" style:page-layout-name="Layout">${header ? "<style:header><text:p>Header marker</text:p></style:header>" : ""}</style:master-page></office:master-styles></office:document-styles>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "file" | "map") {
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  if (route === "map") {
    const files = new Map([["/input.odt", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.odt"]);
    return readZipArchiveEntries(files.get("/input.docx")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  } finally { await fs.destroy(); }
}

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

function inspect(parts: Map<string, Uint8Array>, size: number[], margins?: number[], header = false) {
  const xml = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)));
  const nodes = [...elements(xml("word/document.xml"))];
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "ODT marker");
  const sections = nodes.filter(node => node.localName === "sectPr");
  assert.equal(sections.length, 1);
  assert.deepEqual(sections[0]!.children.map(node => node.localName), [...(header ? ["headerReference"] : []), "pgSz", ...(margins ? ["pgMar"] : [])]);
  const values = (element: string, names: string[]) => names.map(name => {
    const value = sections[0]!.children.find(node => node.localName === element)?.attributes.find(attr => attr.localName === name)?.value;
    assert.ok(value !== undefined, `missing ${element} ${name}`);
    assert.equal(Number.isInteger(Number(value)), true, `${element} ${name} must be integer twips`);
    return Number(value);
  });
  assert.deepEqual(values("pgSz", ["w", "h"]), size);
  if (margins) assert.deepEqual(values("pgMar", ["left", "top", "right", "bottom"]), margins);
  if (header) {
    const reference = sections[0]!.children[0]!;
    const relationship = xml("word/_rels/document.xml.rels").children.find(node => node.attributes.some(attr => attr.localName === "Id" && attr.value === reference.attributes.find(attr => attr.localName === "id")?.value));
    assert.ok(relationship);
    assert.equal(relationship.attributes.find(attr => attr.localName === "Target")?.value, "header1.xml");
    assert.equal([...elements(xml("word/header1.xml"))].filter(node => node.localName === "t").map(node => node.text).join(""), "Header marker");
  }
}

for (const route of ["command", "file", "map"] as const) {
  it(`exports the attached ODT's asymmetric margins and dimensions to DOCX (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-page-margins/input.odt", import.meta.url)));
    inspect(await convert(input, route), [12240, 15840], [2880, 2160, 1080, 1080]);
  });

  for (const selection of ["default", "explicit", "inherited"] as const) it(`exports the ${selection} master page together with its header (${route})`, async () => {
    const input = document('fo:margin-left="2.54cm" fo:margin-top="12.7mm" fo:margin-right="1pc" fo:margin-bottom="12.34pt"', selection, true);
    inspect(await convert(input, route), [14400, 11520], [1440, 720, 240, 247], true);
  });

  it(`preserves zero, shorthand and inherited default page margins (${route})`, async () => {
    for (const [margins, defaults, expected] of [
      ['fo:margin="0pt"', "", [0, 0, 0, 0]],
      ['fo:margin="1in" fo:margin-left="0in"', "", [0, 1440, 1440, 1440]],
      ['fo:margin-left="0pt"', 'fo:margin="1in"', [0, 1440, 1440, 1440]]
    ] as const) inspect(await convert(document(margins, "default", false, defaults), route), [14400, 11520], [...expected]);
  });

  it(`preserves page dimensions without inventing authored margins (${route})`, async () => {
    inspect(await convert(document(""), route), [14400, 11520]);
    inspect(await convert(document("", "default", true), route), [14400, 11520], undefined, true);
  });
}
