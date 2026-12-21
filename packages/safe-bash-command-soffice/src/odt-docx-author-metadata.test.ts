import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-author-metadata/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-author-metadata/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; kind: string; author: string | null; paragraphs: string[]}[];
};
function inspect(output: Uint8Array, expected: string | null, title?: string, editor?: string, created?: string) {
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
    assert.equal(attr(properties, "xmlns:dc"), "http://purl.org/dc/elements/1.1/");
    assert.deepEqual(properties.children.map(node => [node.name, node.text]).sort(), [
      ...(title ? [["dc:title", title]] : []), ...(created ? [["dcterms:created", created]] : []), ...(editor ? [["cp:lastModifiedBy", editor]] : []), ...(expected === null ? [] : [["dc:creator", expected]])
    ].sort());
  } else {
    assert.equal(expected, null, "document author requires a core properties part");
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
for (const expected of reference.cases) it(`retains the recorded WASM document author (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const actual = inspect(await convert(input), expected.author, undefined, undefined, expected.kind === "absent" ? undefined : "2020-01-02T03:04:05");
  const withoutMetadata = readZipArchiveEntries(input);
  withoutMetadata.delete("meta.xml");
  const baseline = inspect(await convert(createStoredZipArchive(Object.fromEntries(withoutMetadata))), null);
  for (const [path, bytes] of baseline) if (path !== "_rels/.rels" && path !== "[Content_Types].xml" && !(expected.kind === "linked" && path === "word/document.xml")) assert.deepEqual(actual.get(path), bytes, path);
  const body = [...elements(parseXml(decode(actual.get("word/document.xml"))))];
  // Field conversion is separate from original-author metadata retention.
  if (expected.kind === "absent" || expected.kind === "metadata-only") {
    assert.deepEqual(body.filter(node => node.localName === "p").map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
    assert.ok(!body.some(node => ["fldSimple", "fldChar", "instrText"].includes(node.localName)));
  }
});

it("retains the original author when the exported DOCX is reread as PDF", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const docx = await convert(fixture("odt-docx-authorship-author-arial-metadata-only"));
    await writeFuseFile(fs, "/input.docx", docx);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), docx);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.getMetadata().author, "Original Author");
    assert.equal(pdf.extractText().trim(), "DocStart\nValue: Plain body end.\nDocEnd");
  } finally {await fs.destroy();}
});

it("keeps author separate from titles and does not confuse the last editor with the original author", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-authorship-author-arial-metadata-only"));
  for (const author of [null, "", "Review &amp; draft"]) {
    entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wrong="urn:wrong"><office:meta><dc:title>Original title</dc:title><wrong:initial-creator>Ignore this</wrong:initial-creator><dc:creator>Last Editor</dc:creator>${author === null ? "" : `<alternate:initial-creator xmlns:alternate="urn:oasis:names:tc:opendocument:xmlns:meta:1.0">${author}</alternate:initial-creator>`}</office:meta></office:document-meta>`));
    inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), author ? "Review & draft" : null, "Original title", "Last Editor");
  }
});

for (const mode of ["file", "storage", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps large author metadata bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const author = "a".repeat(16383) + '🚀 R&D <Q4> "draft" '.repeat(2000) + "  ";
  const entries = readZipArchiveEntries(fixture("odt-docx-authorship-author-arial-metadata-only"));
  const escaped = author.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"><office:meta><meta:initial-creator>${escaped}</meta:initial-creator></office:meta></office:document-meta>`));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<cp:coreProperties")) {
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
      inspect(await readFuseFile(backing, "/source.docx"), author);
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
