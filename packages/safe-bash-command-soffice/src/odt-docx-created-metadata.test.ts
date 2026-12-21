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
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-created-metadata/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-created-metadata/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; kind: string; created: string | null; attributes: {type?: string}}[];
};
function inspect(output: Uint8Array, expected: string | null, datatype?: string, title?: string) {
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
    assert.equal(attr(properties, "xmlns:cp"), "http://schemas.openxmlformats.org/package/2006/metadata/core-properties");
    assert.deepEqual(properties.children.map(node => [node.name, node.text]).sort(), [
      ...(title ? [["dc:title", title]] : []), ...(expected === null ? [] : [["dcterms:created", expected]])
    ].sort());
    const created = properties.children.find(node => node.name === "dcterms:created");
    if (created) {
      assert.equal(attr(properties, "xmlns:dcterms"), "http://purl.org/dc/terms/");
      assert.equal(attr(properties, "xmlns:xsi"), "http://www.w3.org/2001/XMLSchema-instance");
      assert.deepEqual(created.attributes.map(({name, value}) => [name, value]), [["xsi:type", datatype]]);
    }
  } else {
    assert.equal(expected, null, "document creation timestamp requires a core properties part");
    assert.equal(coreRelationships.length, 0);
    assert.equal(coreTypes.length, 0);
  }
  assert.equal(new Set(relationships.children.map(node => attr(node, "Id"))).size, relationships.children.length);
  assert.ok(relationships.children.some(node => attr(node, "Target") === "word/document.xml"));
  return entries;
}
async function convert(input: Uint8Array) {
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(backing, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    return await readFuseFile(backing, "/output/input.docx");
  } finally {await backing.destroy();}
}
for (const expected of reference.cases) it(`retains the recorded WASM creation timestamp (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const actual = inspect(await convert(input), expected.created, expected.attributes.type);
  const withoutMetadata = readZipArchiveEntries(input);
  withoutMetadata.delete("meta.xml");
  const baseline = inspect(await convert(createStoredZipArchive(Object.fromEntries(withoutMetadata))), null);
  // Plain and fixed-field bodies are independent of metadata; linked field refresh is separate.
  for (const [path, bytes] of baseline) if (path !== "_rels/.rels" && path !== "[Content_Types].xml" && (expected.kind !== "linked" || path !== "word/document.xml")) assert.deepEqual(actual.get(path), bytes, path);
});

it("preserves an aliased creation timestamp alongside a title, without inventing absent or empty dates", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-timestamp-created-arial-metadata-only"));
  for (const created of [null, "", "2001-02-03T04:05:06Z"]) {
    entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wrong="urn:wrong"><office:meta><dc:title>Original title</dc:title><wrong:creation-date>Ignore this</wrong:creation-date>${created === null ? "" : `<alternate:creation-date xmlns:alternate="urn:oasis:names:tc:opendocument:xmlns:meta:1.0">${created}</alternate:creation-date>`}</office:meta></office:document-meta>`));
    inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), created || null, "dcterms:W3CDTF", "Original title");
  }
});
