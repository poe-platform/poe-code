import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-statistic-metadata/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-statistic-metadata/${name}.odt`, import.meta.url)));
function inspect(output: Uint8Array, statistics: Record<string, string | undefined>, minutes = "0") {
  const entries = readZipArchiveEntries(output);
  assert.ok(entries.has("docProps/app.xml"), "stored statistics require extended properties");
  const properties = parseXml(decode(entries.get("docProps/app.xml")));
  assert.equal(properties.localName, "Properties");
  assert.equal(attr(properties, "xmlns"), "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties");
  assert.deepEqual(properties.children.map(node => [node.localName, node.text]).sort(), [["TotalTime", minutes], ...Object.entries(statistics)].sort());
  const relationships = parseXml(decode(entries.get("_rels/.rels")));
  const related = relationships.children.filter(node => attr(node, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties");
  assert.equal(related.length, 1);
  assert.equal(attr(related[0]!, "Target"), "docProps/app.xml");
  assert.equal(new Set(relationships.children.map(node => attr(node, "Id"))).size, relationships.children.length);
  const types = parseXml(decode(entries.get("[Content_Types].xml"))).children.filter(node => attr(node, "PartName") === "/docProps/app.xml");
  assert.equal(types.length, 1);
  assert.equal(attr(types[0]!, "ContentType"), "application/vnd.openxmlformats-officedocument.extended-properties+xml");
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
// Recorded WASM results distinguish source metadata from recalculated field caches.
// Absent-statistic controls must remain absent; calculating statistics is separate.
for (const expected of reference.cases) it(`preserves stored document statistics (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const authored = expected.id.endsWith("metadata") || expected.id.endsWith("metadata-only");
  const actual = inspect(await convert(input), authored ? expected.statistics : {});
  const withoutMetadata = readZipArchiveEntries(input);
  withoutMetadata.delete("meta.xml");
  const baseline = inspect(await convert(createStoredZipArchive(Object.fromEntries(withoutMetadata))), {});
  for (const [path, bytes] of baseline) if (path !== "docProps/app.xml" && !(expected.id.includes("-linked") && path === "word/document.xml")) assert.deepEqual(actual.get(path), bytes, path);
});

it("resolves statistic element and attribute namespaces and preserves duration and core metadata", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-statistic-word-arial-metadata-only"));
  entries.set("meta.xml", encode('<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:m="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:wrong="urn:wrong"><office:meta><dc:title>Original title</dc:title><m:editing-duration>PT1H2M3S</m:editing-duration><wrong:document-statistic m:word-count="99"/><m:document-statistic wrong:word-count="88" word-count="77" m:word-count="0" m:character-count="21" m:non-whitespace-character-count="17" m:paragraph-count="3" m:page-count="2"/></office:meta></office:document-meta>'));
  const actual = inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), {Words: "0", CharactersWithSpaces: "21", Characters: "17", Paragraphs: "3", Pages: "2"}, "62");
  assert.equal(parseXml(decode(actual.get("docProps/core.xml"))).children.find(node => node.localName === "title")?.text, "Original title");
});

it("bounds invalid statistic values without inventing absent counts", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-statistic-word-arial-metadata-only"));
  for (const value of ["", "-1", "1.5", "NaN", "Infinity", "2147483648", "0x10", "1e2", "9".repeat(16384)]) {
    entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"><office:meta><meta:document-statistic meta:word-count="${value}" meta:page-count="1"/></office:meta></office:document-meta>`));
    inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), {Pages: "1"});
  }
});
for (const mode of ["file", "storage", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps stored-statistic metadata bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-statistic-word-arial-metadata-only");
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
      inspect(await readFuseFile(backing, "/source.docx"), {Words: "999", CharactersWithSpaces: "999", Paragraphs: "999", Pages: "1"});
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
