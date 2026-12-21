import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-modified-metadata/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-modified-metadata/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; kind: string; modified: string | null; attributes: Record<string, string>; paragraphs: string[]}[];
};
function inspect(output: Uint8Array, modified: string | null, title?: string) {
  const entries = readZipArchiveEntries(output);
  const relationships = parseXml(decode(entries.get("_rels/.rels")));
  const types = parseXml(decode(entries.get("[Content_Types].xml")));
  const coreRelationships = relationships.children.filter(node => attr(node, "Type") === "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties");
  const coreTypes = types.children.filter(node => attr(node, "PartName") === "/docProps/core.xml");
  const core = entries.get("docProps/core.xml");
  if (core) {
    assert.equal(coreRelationships.length, 1);
    assert.equal(attr(coreRelationships[0]!, "Target"), "docProps/core.xml");
    assert.equal(coreTypes.length, 1);
    assert.equal(attr(coreTypes[0]!, "ContentType"), "application/vnd.openxmlformats-package.core-properties+xml");
    const properties = parseXml(decode(core));
    assert.equal(properties.name, "cp:coreProperties");
    if (modified) {
      assert.equal(attr(properties, "xmlns:dcterms"), "http://purl.org/dc/terms/");
      assert.equal(attr(properties, "xmlns:xsi"), "http://www.w3.org/2001/XMLSchema-instance");
      const timestamp = properties.children.find(node => node.name === "dcterms:modified")!;
      assert.deepEqual(timestamp.attributes.map(attribute => [attribute.name, attribute.value]), [["xsi:type", "dcterms:W3CDTF"]]);
    }
    assert.equal(attr(properties, "xmlns:cp"), "http://schemas.openxmlformats.org/package/2006/metadata/core-properties");
    assert.deepEqual(properties.children.filter(node => !["dcterms:created", "cp:lastPrinted"].includes(node.name)).map(node => [node.name, node.text]).sort(), [
      ...(title ? [["dc:title", title]] : []), ...(modified === null ? [] : [["dcterms:modified", modified]])
    ].sort());
  } else {
    assert.equal(modified, null, "authored modification timestamp requires a core properties part");
    assert.equal(title, undefined);
    assert.equal(coreRelationships.length, 0);
    assert.equal(coreTypes.length, 0);
  }
  assert.equal(new Set(relationships.children.map(node => attr(node, "Id"))).size, relationships.children.length);
  assert.ok(relationships.children.some(node => attr(node, "Target") === "word/document.xml"));
  return entries;
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    return await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}
for (const expected of reference.cases) it(`retains the recorded WASM document modification timestamp (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.equal(expected.modified, expected.kind === "absent" ? null : "2021-02-03T04:05:06Z");
  assert.deepEqual(expected.attributes, expected.modified ? {type: "dcterms:W3CDTF"} : {});
  const actual = inspect(await convert(input), expected.modified);
  const withoutMetadata = readZipArchiveEntries(input);
  withoutMetadata.delete("meta.xml");
  const baseline = inspect(await convert(createStoredZipArchive(Object.fromEntries(withoutMetadata))), null);
  for (const [path, bytes] of baseline) if (path !== "_rels/.rels" && path !== "[Content_Types].xml" && !(expected.kind === "linked" && path === "word/document.xml")) assert.deepEqual(actual.get(path), bytes, path);
  if (expected.kind === "absent" || expected.kind === "metadata-only") {
    const body = [...elements(parseXml(decode(actual.get("word/document.xml"))))];
    assert.deepEqual(body.filter(node => node.localName === "p").map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
    assert.ok(!body.some(node => ["fldSimple", "fldChar", "instrText"].includes(node.localName)));
  }
});

it("resolves modification-date namespaces without confusing creation or print timestamps", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-timestamp-modified-arial-metadata-only"));
  for (const modified of [null, "", "2021-02-03T04:05:06Z"]) {
    entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:wrong="urn:wrong"><office:meta><dc:title>Original title</dc:title><wrong:date>1999-01-01T00:00:00Z</wrong:date><meta:creation-date>2020-01-02T03:04:05Z</meta:creation-date><meta:print-date>2022-03-04T05:06:07Z</meta:print-date>${modified === null ? "" : `<alternate:date xmlns:alternate="http://purl.org/dc/elements/1.1/">${modified}</alternate:date>`}</office:meta></office:document-meta>`));
    inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), modified || null, "Original title");
  }
});
