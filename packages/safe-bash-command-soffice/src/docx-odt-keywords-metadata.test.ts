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
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const base = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-title-metadata/absent.docx", import.meta.url))));
function source(value: string | null, properties = "<dc:title>Original Title</dc:title>") {
  return createStoredZipArchive({...Object.fromEntries(base), "docProps/core.xml": encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">${properties}${value === null ? "" : `<cp:keywords>${escape(value)}</cp:keywords>`}</cp:coreProperties>`)});
}
function inspect(output: Uint8Array, expected: readonly string[], other: [string, string][] = [["dc:title", "Original Title"]]) {
  const entries = readZipArchiveEntries(output);
  const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")));
  const registered = manifest.children.filter(node => attr(node, "manifest:full-path") === "meta.xml");
  const metadata = entries.get("meta.xml");
  if (metadata) {
    const root = parseXml(decode(metadata), {retainContent: true});
    assert.equal(root.name, "office:document-meta");
    assert.equal(attr(root, "xmlns:meta"), "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
    const meta = root.children.find(node => node.name === "office:meta")!;
    assert.deepEqual(meta.children.filter(node => node.name === "meta:keyword").map(text), expected);
    assert.deepEqual(meta.children.filter(node => node.name !== "meta:keyword").map(node => [node.name, text(node)]), other);
    assert.equal(registered.length, 1);
    assert.equal(attr(registered[0]!, "manifest:media-type"), "text/xml");
  } else {
    assert.deepEqual(expected, [], "nonempty keywords require meta.xml");
    assert.deepEqual(other, []);
    assert.equal(registered.length, 0);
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
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Non-core parts match the title fixture; the body has no fields.
const cases: [string | null, string[]][] = [
  [null, []], ["", []], ["Quarterly planning", ["Quarterly", "planning"]],
  ["Résumé 中文 🚀", ["Résumé", "中文", "🚀"]], ['R&D <Q4> "draft"', ["R&D", "<Q4>", '"draft"']],
  ["alpha,beta", ["alpha", "beta"]], ["alpha;beta", ["alpha", "beta"]], ["alpha:beta", ["alpha", "beta"]],
  ["alpha\tbeta", ["alpha", "beta"]], ["alpha , ;:\t beta", ["alpha", "beta"]], ["alpha,,,beta", ["alpha", "beta"]]
];
it("retains DOCX keyword entries with recorded ODT semantics and unchanged body/styles", async () => {
  const baseline = inspect(await convert(source(null)), []);
  for (const [value, expected] of cases) {
    const actual = inspect(await convert(source(value)), expected);
    for (const [path, bytes] of baseline) if (path !== "meta.xml") assert.deepEqual(actual.get(path), bytes, `${value}: ${path}`);
  }
});

it("retains keywords independently of other metadata, namespaces and character references", async () => {
  const other: [string, string][] = [["dc:title", "Original Title"], ["dc:subject", "Original Subject"], ["dc:description", "Original Description"], ["meta:initial-creator", "Original Writer"], ["dc:creator", "Last Editor"], ["meta:editing-cycles", "7"], ["meta:creation-date", "2024-02-29T12:34:56Z"], ["dc:date", "2025-01-02T03:04:05Z"], ["dc:language", "en-US"]];
  const properties = '<dc:title>Original Title</dc:title><dc:subject>Original Subject</dc:subject><dc:description>Original Description</dc:description><dc:creator>Original Writer</dc:creator><cp:lastModifiedBy>Last Editor</cp:lastModifiedBy><cp:revision>7</cp:revision><dcterms:created>2024-02-29T12:34:56Z</dcterms:created><dcterms:modified>2025-01-02T03:04:05Z</dcterms:modified><dc:language>en-US</dc:language><dc:keywords>Wrong namespace</dc:keywords>';
  inspect(await convert(source(null, properties)), [], other);
  inspect(await convert(source(null, properties + '<alternate:keywords xmlns:alternate="http://schemas.openxmlformats.org/package/2006/metadata/core-properties">R&#233;sum&#233;&#32;<![CDATA[;]]>&#9;&#20013;&#25991; &#128640;</alternate:keywords>')), ["Résumé", "中文", "🚀"], other);
});

it("preserves literal nonseparator whitespace and order without inventing empty keywords", async () => {
  for (const [value, expected] of [[" ;:\t,", []], [" \talpha;alpha;beta: ", ["alpha", "alpha", "beta"]], ["alpha\nbeta,\u00a0gamma\u00a0", ["alpha\nbeta", "\u00a0gamma\u00a0"]]] as const) inspect(await convert(source(value, "")), expected, []);
  inspect(await convert(source(null, "")), [], []);
  inspect(await convert(source("", "")), [], []);
  const entries = new Map(base);
  entries.delete("docProps/core.xml");
  inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), [], []);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps keyword metadata streaming bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  // Split UTF-8, a separator and one long keyword across retained read chunks.
  const keywords = ["a".repeat(16383) + "🚀", "&".repeat(16378), ...Array<string>(100).fill('中文<Q4>"draft"')];
  const input = source(keywords.join(", "), ""), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<meta:keyword>")) {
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
      inspect(await readFuseFile(backing, "/source.odt"), keywords, []);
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
