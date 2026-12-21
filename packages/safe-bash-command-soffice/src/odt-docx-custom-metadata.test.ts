import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-custom-metadata/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-custom-metadata/${name}.odt`, import.meta.url)));
const namespace = "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties";
function inspect(output: Uint8Array, expected: {name: string; type: string; value: string}[]) {
  const entries = readZipArchiveEntries(output);
  const relationships = parseXml(decode(entries.get("_rels/.rels")));
  const types = parseXml(decode(entries.get("[Content_Types].xml")));
  const customRelationships = relationships.children.filter(node => attr(node, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties");
  const customTypes = types.children.filter(node => attr(node, "PartName") === "/docProps/custom.xml");
  const custom = entries.get("docProps/custom.xml");
  assert.equal(!!custom, expected.length > 0, "authored custom properties require a custom part");
  assert.equal(customRelationships.length, expected.length ? 1 : 0);
  assert.equal(customTypes.length, expected.length ? 1 : 0);
  if (custom) {
    assert.equal(attr(customRelationships[0]!, "Target"), "docProps/custom.xml");
    assert.equal(attr(customTypes[0]!, "ContentType"), "application/vnd.openxmlformats-officedocument.custom-properties+xml");
    const properties = parseXml(decode(custom));
    assert.equal(attr(properties, "xmlns"), namespace);
    assert.equal(attr(properties, "xmlns:vt"), "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes");
    assert.deepEqual(properties.children.map((node, index) => {
      assert.equal(node.localName, "property");
      assert.equal(attr(node, "fmtid"), "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}");
      assert.equal(attr(node, "pid"), String(index + 2));
      assert.equal(node.children.length, 1);
      return {name: attr(node, "name"), type: node.children[0]!.localName, value: node.children[0]!.text};
    }), expected);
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
for (const expected of reference.cases) it(`retains recorded WASM custom properties (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const actual = inspect(await convert(input), expected.properties);
  const withoutMetadata = readZipArchiveEntries(input);
  withoutMetadata.delete("meta.xml");
  const baseline = inspect(await convert(createStoredZipArchive(Object.fromEntries(withoutMetadata))), []);
  // Linked fields refresh from metadata; unrelated parts remain unchanged.
  for (const [path, bytes] of baseline) if (path !== "_rels/.rels" && path !== "[Content_Types].xml" && !(expected.kind === "linked" && path === "word/document.xml")) assert.deepEqual(actual.get(path), bytes, path);
});

function document(properties: string) {
  const entries = readZipArchiveEntries(fixture("odt-docx-custom-text-arial-metadata-only"));
  entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:m="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:wrong="urn:wrong" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>Core title</dc:title>${properties}</office:meta></office:document-meta>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");

it("retains distinct named scalar properties, namespaces, empty strings and Unicode without changing core metadata", async () => {
  const name = 'R&D "名"\t\n\r', value = '  🚀 <review> & "draft"\r\n  ';
  const actual = inspect(await convert(document(
    `<m:user-defined m:name="${escape(name)}">${escape(value)}</m:user-defined>`
    + '<m:user-defined m:name="Empty" m:value-type="string"/>'
    + '<m:user-defined m:name="Number" m:value-type="float">123456789012345.25</m:user-defined>'
    + '<m:user-defined m:name="Boolean" m:value-type="boolean">false</m:user-defined>'
    + '<m:user-defined m:name="Date" m:value-type="date">2020-01-02T03:04:05.123456+02:00</m:user-defined>'
    + '<wrong:user-defined m:name="Wrong element">Ignored</wrong:user-defined>'
    + '<m:user-defined wrong:name="Wrong name">Ignored</m:user-defined>'
    + '<m:user-defined m:name="Unsupported" m:value-type="duration">PT1H</m:user-defined>'
  )), [{name, type: "lpwstr", value}, {name: "Empty", type: "lpwstr", value: ""},
    {name: "Number", type: "r8", value: "123456789012345.25"}, {name: "Boolean", type: "bool", value: "0"},
    {name: "Date", type: "filetime", value: "2020-01-02T01:04:05.123456Z"}]);
  assert.equal(parseXml(decode(actual.get("docProps/core.xml"))).children.find(node => node.name === "dc:title")?.text, "Core title");
});

for (const mode of ["file", "storage", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps large custom metadata bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const name = "n".repeat(16383) + '🚀 R&D <Q4> "draft" '.repeat(1000);
  const value = "v".repeat(16383) + '🚀 & <value>\r\n '.repeat(2000);
  const properties = Array.from({length: 16}, (_, i) => ({name: String(i), type: "lpwstr", value: ""}));
  properties.push({name, type: "lpwstr", value});
  const input = document(properties.map(p => `<m:user-defined m:name="${escape(p.name)}">${escape(p.value)}</m:user-defined>`).join(""));
  const saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<Properties xmlns=")) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.odt", input); await writeFuseFile(backing, "/source.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/source.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "file") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.docx"), properties);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.docx"), saved);
    }
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
