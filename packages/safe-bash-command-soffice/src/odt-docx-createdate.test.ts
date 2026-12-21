import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-createdate/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-createdate/reference.json", import.meta.url), "utf8")) as {
  cases: {base: string; kind: string; font: string; paragraphs: string[]; fields: {instruction: string; result: string; start: number}[]}[];
};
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
    return [...elements(parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml"))))];
  } finally {await fs.destroy();}
}
function creationField(body: XmlElement[], expected: string, instruction: string, offset = 7) {
  const paragraph = body.filter(node => node.localName === "p")[1]!;
  const nodes = [...elements(paragraph)];
  assert.deepEqual(body.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), ["begin", "separate", "end"]);
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text.trim()), [instruction.trim()]);
  assert.ok(!body.some(node => node.localName === "fldSimple" || attr(node, "w:fldLock") === "true"));
  const begin = nodes.findIndex(node => attr(node, "w:fldCharType") === "begin");
  const separate = nodes.findIndex(node => attr(node, "w:fldCharType") === "separate");
  const end = nodes.findIndex(node => attr(node, "w:fldCharType") === "end");
  assert.equal(nodes.slice(0, begin).filter(node => node.localName === "t").map(node => node.text).join("").length, offset);
  assert.equal(nodes.slice(separate, end).filter(node => node.localName === "t").map(node => node.text).join(""), expected);
  return paragraph.children.find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === expected))!;
}
// Compact recorded LibreOffice WASM 2.7.2 expectations; no live oracle.
for (const expected of reference.cases) it(`preserves recorded WASM creation fields (${expected.base})`, async () => {
  const body = await convert(fixture(expected.base));
  assert.deepEqual(body.filter(node => node.localName === "p").map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  if (expected.fields.length) {
    const field = expected.fields[0]!;
    const run = creationField(body, field.result, field.instruction, field.start);
    const nodes = [...elements(run)];
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "w:ascii"), expected.font);
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "w:val"), "36");
    assert.equal(attr(nodes.find(node => node.localName === "color")!, "w:val"), "3466A3");
  } else assert.ok(!body.some(node => ["fldSimple", "fldChar", "instrText"].includes(node.localName)));
});

it("resolves date styles in styles.xml and refreshes an empty field", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-timestamp-created-arial-linked"));
  const content = decode(entries.get("content.xml"));
  const start = content.indexOf("<number:date-style"), end = content.indexOf("</number:date-style>") + "</number:date-style>".length;
  entries.set("content.xml", encode(content.slice(0, start) + content.slice(end).replace('>1999-01-01 00:00:00</text:creation-date>', '/>')));
  const style = content.slice(start, end).replace("<number:date-style", '<number:date-style xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"');
  entries.set("styles.xml", encode(decode(entries.get("styles.xml")).replace("</office:styles>", style + "</office:styles>")));
  const expected = reference.cases.find(row => row.kind === "linked")!.fields[0]!;
  creationField(await convert(createStoredZipArchive(Object.fromEntries(entries))), expected.result, expected.instruction);
});

it("keeps a large fixed cache in bounded storage", async t => {
  const entries = readZipArchiveEntries(fixture("odt-docx-timestamp-created-arial-fixed"));
  const cached = "1999-01-01 & <cached> ".repeat(2000);
  entries.set("content.xml", encode(decode(entries.get("content.xml")).replace("1999-01-01 00:00:00", cached.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"))));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const expected = reference.cases.find(row => row.kind === "fixed")!.fields[0]!;
  creationField(await convert(createStoredZipArchive(Object.fromEntries(entries))), cached, expected.instruction);
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-timestamp-created-arial-linked"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("CREATEDATE")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel field") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
