import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {describe, it} from "node:test";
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
for (const [property, odfProperty, otherProperty, otherOdfProperty, otherDate, prefix] of [
  ["created", "meta:creation-date", "modified", "dc:date", "2020-06-07T08:09:10Z", "date"],
  ["modified", "dc:date", "created", "meta:creation-date", "2010-01-02T03:04:05Z", "date"],
  ["lastPrinted", "meta:print-date", "created", "meta:creation-date", "2010-01-02T03:04:05Z", "cp"]
] as const) describe(`DOCX ${property} metadata`, () => {
  function input(value: string | null, title = true, extra = "") {
    return createStoredZipArchive({...Object.fromEntries(base), "docProps/core.xml": encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:date="http://purl.org/dc/terms/">${title ? "<dc:title>Original Title</dc:title>" : ""}${value === null ? "" : `<${prefix}:${property} xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="date:W3CDTF">${value}</${prefix}:${property}>`}${extra}</cp:coreProperties>`)});
  }
  function timestamp(value: string) {
    // Compare UTC components and nanoseconds separately: JS Date drops sub-ms precision.
    const zoned = value.endsWith("Z") || value.slice(10).includes("+") || value.slice(10).includes("-");
    const fraction = value.includes(".") ? value.split(".")[1]!.split("Z")[0]!.split("+")[0]!.split("-")[0]! : "";
    const time = Date.parse(value + (zoned ? "" : "Z"));
    assert.ok(Number.isFinite(time), value);
    return [Math.floor(time / 1000), fraction.padEnd(9, "0")];
  }
  function inspect(output: Uint8Array, expected: string | null, title = true, other: [string, string][] = []) {
    const entries = readZipArchiveEntries(output);
    const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
    assert.equal(text(content.find(node => node.name === "office:text")!), "Before Original Title After");
    const manifest = parseXml(decode(entries.get("META-INF/manifest.xml")));
    const registered = manifest.children.filter(node => attr(node, "manifest:full-path") === "meta.xml");
    const metadata = entries.get("meta.xml");
    if (!title && expected === null) {
      assert.equal(metadata, undefined);
      assert.equal(registered.length, 0);
      return entries;
    }
    assert.ok(metadata);
    assert.equal(registered.length, 1);
    assert.equal(attr(registered[0]!, "manifest:media-type"), "text/xml");
    const root = parseXml(decode(metadata), {retainContent: true});
    const properties = root.children.find(node => node.name === "office:meta")!.children;
    const dates = properties.filter(node => node.name === odfProperty);
    assert.equal(dates.length, expected === null ? 0 : 1);
    if (expected !== null) {
      assert.equal(attr(root, "xmlns:meta"), "urn:oasis:names:tc:opendocument:xmlns:meta:1.0");
      assert.deepEqual(timestamp(dates[0]!.text), timestamp(expected));
      if (expected === "2023-04-05T06:07:08") assert.equal(dates[0]!.text, expected, "timezone-free input stays timezone-free");
    }
    assert.deepEqual(properties.filter(node => node.name !== odfProperty).map(node => [node.name, node.text]), [...(title ? [["dc:title", "Original Title"]] : []), ...other]);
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
  // b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The body/package matches the title fixture.
  const cases: [string | null, string | null][] = [
    [null, null], ["", null],
    ["2020-02-29T23:45:06Z", "2020-02-29T23:45:06"],
    ["2023-04-05T06:07:08", "2023-04-05T06:07:08"],
    ["2024-02-29T12:34:56.125Z", "2024-02-29T12:34:56.125000000"],
    ["2023-04-05T06:07:08+02:30", "2023-04-05T03:37:08"],
    ["2023-04-05T06:07:08-05:00", "2023-04-05T11:07:08"],
    ["2024-02-29", "2024-02-29T00:00:00"],
    ["2024-03-01T00:30:00+02:00", "2024-02-29T22:30:00"],
    ["2023-12-31T23:30:00-02:00", "2024-01-01T01:30:00"],
    ["2024-02-29T12:34:56.123456789Z", "2024-02-29T12:34:56.123456789"],
    [property === "created" ? "2010-01-02T03:04:05Z" : property === "modified" ? "2020-06-07T08:09:10Z" : "2023-10-11T12:13:14Z", property === "created" ? "2010-01-02T03:04:05" : property === "modified" ? "2020-06-07T08:09:10" : "2023-10-11T12:13:14"]
  ];
  it("preserves DOCX timestamps with recorded ODT semantics and unchanged content/styles", async () => {
    const baseline = inspect(await convert(input(null)), null);
    for (const [value, expected] of cases) {
      const actual = inspect(await convert(input(value, true, `<date:${otherProperty}>${otherDate}</date:${otherProperty}>${property === "lastPrinted" ? "<date:modified>2020-06-07T08:09:10Z</date:modified>" : "<cp:lastPrinted>2023-10-11T12:13:14Z</cp:lastPrinted>"}<${prefix === "cp" ? "date" : "cp"}:${property}>1999-01-01T00:00:00Z</${prefix === "cp" ? "date" : "cp"}:${property}>`)), expected, true, [[otherOdfProperty, otherDate], property === "lastPrinted" ? ["dc:date", "2020-06-07T08:09:10Z"] : ["meta:print-date", "2023-10-11T12:13:14Z"]]);
      for (const [path, bytes] of baseline) if (path !== "meta.xml") assert.deepEqual(actual.get(path), bytes, `${value}: ${path}`);
    }
  });
  it("writes date metadata without a title and omits absent, empty, and wrong-namespace values", async () => {
    for (const [value, expected] of [cases[0]!, cases[1]!, cases[2]!]) inspect(await convert(input(value, false, `<${prefix === "cp" ? "date" : "cp"}:${property}>1999-01-01T00:00:00Z</${prefix === "cp" ? "date" : "cp"}:${property}>`)), expected, false);
    const entries = new Map(base); entries.delete("docProps/core.xml");
    inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))), null, false);
  });
  for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "output limit"] as const)
  it(`preserves date metadata and atomic bounded publication (${mode})`, async t => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
    const source = input("2024-02-29T12:34:56.123456789Z", false), saved = encode("previous ODT");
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
      const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
      if (mode === "file" || mode === "command") {
        assert.equal((await pending).exitCode, 0, diagnostic);
        inspect(await readFuseFile(backing, "/source.odt"), "2024-02-29T12:34:56.123456789", false);
      } else {
        if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
        else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
        assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
      }
      assert.ok(reached);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    } finally {await backing.destroy();}
  });
});
