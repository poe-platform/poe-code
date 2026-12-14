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
const base = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-title-metadata/absent.docx", import.meta.url))));
function input(language: string | null, title = true, extra = "") {
  return createStoredZipArchive({...Object.fromEntries(base), "docProps/core.xml": encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">${title ? "<dc:title>Original Title</dc:title>" : ""}${language === null ? "" : `<dc:language>${language}</dc:language>`}${extra}</cp:coreProperties>`)});
}
function inspect(output: Uint8Array, expected: string | null, title = true) {
  const entries = readZipArchiveEntries(output);
  const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")));
  const registered = manifest.children.filter(node => attr(node, "manifest:full-path") === "meta.xml");
  const metadata = entries.get("meta.xml");
  if (!title && expected === null) {
    assert.equal(metadata, undefined);
    assert.equal(registered.length, 0);
    return entries;
  }
  assert.ok(metadata, "document language requires meta.xml");
  assert.equal(registered.length, 1);
  assert.equal(attr(registered[0]!, "manifest:media-type"), "text/xml");
  const root = parseXml(decode(metadata), {retainContent: true});
  assert.equal(attr(root, "xmlns:dc"), "http://purl.org/dc/elements/1.1/");
  const properties = root.children.find(node => node.name === "office:meta")!.children;
  const languages = properties.filter(node => node.name === "dc:language");
  assert.equal(languages.length, expected === null ? 0 : 1);
  if (expected !== null) assert.equal(new Intl.Locale(languages[0]!.text).maximize().toString(), new Intl.Locale(expected).maximize().toString());
  assert.deepEqual(properties.filter(node => node.name !== "dc:language").map(node => [node.name, node.text]), title ? [["dc:title", "Original Title"]] : []);
  return entries;
}
async function convert(source: Uint8Array) {
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return files.get("/source.odt")!;
}

// Recorded from Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All non-core parts match the title fixture.
// Default scripts may be omitted, but nondefault scripts must survive.
const cases: [string | null, string | null][] = [
  [null, null], ["", null], ["en-US", "en-US"], ["pl-PL", "pl-PL"],
  ["zh-Hant-TW", "zh-TW"], ["ar-SA", "ar-SA"], ["sr-Latn-RS", "sr-Latn-RS"],
  ["fr", "fr"], ["zh-Hans-TW", "zh-Hans-TW"], ["zh-Hant-CN", "zh-Hant-CN"],
  ["sr-Cyrl-RS", "sr-RS"], ["az-Arab-IR", "az-Arab-IR"]
];
it("preserves document language with recorded ODT semantics and unchanged content/styles", async () => {
  const baseline = inspect(await convert(input(null)), null);
  for (const [value, expected] of cases) {
    const actual = inspect(await convert(input(value)), expected);
    assert.deepEqual([...actual.keys()].sort(), [...baseline.keys()].sort());
    for (const [path, bytes] of baseline) if (path !== "meta.xml") assert.deepEqual(actual.get(path), bytes, `${value}: ${path}`);
  }
});
it("writes language without a title and omits absent, empty, and wrong-namespace values", async () => {
  for (const [value, expected] of [cases[0]!, cases[1]!, cases[6]!]) inspect(await convert(input(value, false, '<cp:language>pl-PL</cp:language>')), expected, false);
  const parts = new Map(base); parts.delete("docProps/core.xml");
  inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))), null, false);
  inspect(await convert(input(null, false, '<alternate:language xmlns:alternate="http://purl.org/dc/elements/1.1/">az-Arab-IR</alternate:language>')), "az-Arab-IR", false);
});
for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`preserves language and atomic bounded publication (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const source = input("zh-Hans-TW", false), saved = encode("previous ODT");
  let reached = false, diagnostic = "";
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
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), "zh-Hans-TW", false);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
