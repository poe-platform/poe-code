import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const base = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-title-metadata/absent.docx", import.meta.url))));
function source(value: string | null, author: string | null = null) {
  const escaped = (value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return createStoredZipArchive({...Object.fromEntries(base), "docProps/core.xml": encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Original Title</dc:title>${value === null ? "" : `<cp:lastModifiedBy>${escaped}</cp:lastModifiedBy>`}${author === null ? "" : `<dc:creator>${author}</dc:creator>`}</cp:coreProperties>`)});
}
function inspect(output: Uint8Array, expected: string | null, other: [string, string][] = [["dc:title", "Original Title"]]) {
  const entries = readZipArchiveEntries(output);
  const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")));
  const metadataEntry = manifest.children.filter(node => attr(node, "manifest:full-path") === "meta.xml");
  const metadata = entries.get("meta.xml");
  if (metadata) {
    const root = parseXml(decode(metadata), {retainContent: true});
    assert.equal(root.name, "office:document-meta");
    assert.equal(attr(root, "xmlns:office"), "urn:oasis:names:tc:opendocument:xmlns:office:1.0");
    assert.equal(attr(root, "xmlns:dc"), "http://purl.org/dc/elements/1.1/");
    assert.equal(attr(root, "office:version"), "1.3");
    assert.equal(attr(root, "xmlns:meta"), "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
    const meta = root.children.find(node => node.name === "office:meta")!;
    assert.ok(meta);
    const editors = meta.children.filter(node => node.name === "dc:creator");
    assert.equal(editors.length, expected === null ? 0 : 1);
    assert.equal(editors[0] ? text(editors[0]) : null, expected);
    assert.deepEqual(meta.children.filter(node => node.name !== "dc:creator").map(node => [node.name, text(node)]), other);
    assert.equal(metadataEntry.length, 1);
    assert.equal(attr(metadataEntry[0]!, "manifest:media-type"), "text/xml");
  } else {
    assert.equal(expected, null, "nonempty last editor requires meta.xml");
    assert.deepEqual(other, []);
    assert.equal(metadataEntry.length, 0);
  }
  const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  assert.equal(text(content.find(node => node.name === "office:text")!), "Before Original Title After");
  return entries;
}
async function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return files.get("/source.odt")!;
}

// Recorded from Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All non-core parts match the title fixture; the body has no fields.
const cases = {absent: null, empty: "", plain: "Quarterly planning", unicode: "Résumé 中文 🚀", escaped: 'R&D <Q4> "draft"', padded: "  Draft  Report  ", distinct: "Last Editor"};
it("retains DOCX last editors with the recorded ODT semantics and unchanged body/styles", async () => {
  const baseline = inspect(await convert(source(null)), null);
  for (const [name, expected] of Object.entries(cases)) {
    const actual = inspect(await convert(source(expected, name === "distinct" ? "Original Writer" : null)), expected || null, [["dc:title", "Original Title"], ...(name === "distinct" ? [["meta:initial-creator", "Original Writer"] as [string, string]] : [])]);
    for (const [path, bytes] of baseline) if (path !== "META-INF/manifest.xml" && path !== "meta.xml") assert.deepEqual(actual.get(path), bytes, `${name}: ${path}`);
    const manifest = parseXml(decode(actual.get("META-INF/manifest.xml")));
    const originalManifest = parseXml(decode(baseline.get("META-INF/manifest.xml")));
    assert.deepEqual(manifest.attributes, originalManifest.attributes);
    assert.deepEqual(manifest.children, originalManifest.children);
  }
});

it("keeps the last editor independent of the original author and other metadata", async () => {
  const entries = new Map(base);
  const other: [string, string][] = [["dc:title", "Original Title"], ["dc:subject", "Original Subject"], ["dc:description", "Original Description"], ["meta:initial-creator", "Original Writer"], ["meta:editing-cycles", "7"], ["meta:creation-date", "2024-02-29T12:34:56Z"], ["dc:date", "2025-01-02T03:04:05Z"], ["dc:language", "en-US"]];
  for (const editor of [null, "", "Last Editor"]) {
    entries.set("docProps/core.xml", encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:title>Original Title</dc:title><dc:subject>Original Subject</dc:subject><dc:description>Original Description</dc:description><dc:language>en-US</dc:language><dcterms:modified>2025-01-02T03:04:05Z</dcterms:modified><cp:revision>7</cp:revision><dcterms:created>2024-02-29T12:34:56Z</dcterms:created><dc:lastModifiedBy>Wrong namespace</dc:lastModifiedBy><dc:creator>Original Writer</dc:creator>${editor === null ? "" : `<alternate:lastModifiedBy xmlns:alternate="http://schemas.openxmlformats.org/package/2006/metadata/core-properties">${editor}</alternate:lastModifiedBy>`}</cp:coreProperties>`));
    inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), editor || null, other);
  }
});

it("decodes numeric character references in the last editor", async () => {
  const entries = new Map(base);
  entries.set("docProps/core.xml", encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><cp:lastModifiedBy>R&#233;sum&#233; &#20013;&#25991; &#128640;</cp:lastModifiedBy></cp:coreProperties>'));
  inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), "Résumé 中文 🚀", []);
});

it("does not invent a last editor when the source has no core properties", async () => {
  const entries = readZipArchiveEntries(source(null));
  entries.delete("docProps/core.xml");
  inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), null, []);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps last-editor metadata streaming bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  // A multi-byte character straddles the retained 16 KiB read boundary; escaping
  // expands subsequent chunks beyond it. The editor must stay intact in both cases.
  const editor = "a".repeat(16383) + '🚀 R&D <Q4> "draft" '.repeat(2000) + "  ";
  const input = source(editor), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<office:document-meta")) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), editor);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
