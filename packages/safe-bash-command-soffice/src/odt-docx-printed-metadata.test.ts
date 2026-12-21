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
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-printed-metadata/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-printed-metadata/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; kind: string; printed: string | null; attributes: Record<string, string>}[];
};
function inspect(output: Uint8Array, expected: string | null, title?: string) {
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
    assert.deepEqual(properties.children.filter(node => !["dcterms:created", "dcterms:modified"].includes(node.name)).map(node => [node.name, node.text]).sort(), [
      ...(title ? [["dc:title", title]] : []), ...(expected === null ? [] : [["cp:lastPrinted", expected]])
    ].sort());
    const printed = properties.children.find(node => node.name === "cp:lastPrinted");
    if (printed) {
      assert.deepEqual(printed.attributes, []);
    }
  } else {
    assert.equal(expected, null, "document last-print timestamp requires a core properties part");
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
for (const expected of reference.cases) it(`retains the recorded WASM last-print timestamp (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(expected.attributes, {});
  const actual = inspect(await convert(input), expected.printed);
  const withoutMetadata = readZipArchiveEntries(input);
  withoutMetadata.delete("meta.xml");
  const baseline = inspect(await convert(createStoredZipArchive(Object.fromEntries(withoutMetadata))), null);
  for (const [path, bytes] of baseline) if (path !== "_rels/.rels" && path !== "[Content_Types].xml" && !(expected.kind === "linked" && path === "word/document.xml")) assert.deepEqual(actual.get(path), bytes, path);
});

it("resolves print-date namespaces and preserves unrelated properties without inventing absent dates", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-timestamp-printed-arial-metadata-only"));
  for (const printed of [null, "", "2001-02-03T04:05:06Z"]) {
    entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:wrong="urn:wrong"><office:meta><dc:title>Original title</dc:title><meta:creation-date>2020-01-02T03:04:05Z</meta:creation-date><dc:date>2021-02-03T04:05:06Z</dc:date><wrong:print-date>1999-01-01T00:00:00Z</wrong:print-date>${printed === null ? "" : `<alternate:print-date xmlns:alternate="urn:oasis:names:tc:opendocument:xmlns:meta:1.0">${printed}</alternate:print-date>`}</office:meta></office:document-meta>`));
    const actual = inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), printed || null, "Original title");
    const properties = parseXml(decode(actual.get("docProps/core.xml")));
    assert.equal(properties.children.find(node => node.name === "dcterms:created")?.text, "2020-01-02T03:04:05Z");
  }
});
