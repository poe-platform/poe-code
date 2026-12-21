import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-custom-fields/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-custom-metadata/${name}.odt`, import.meta.url)));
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
for (const expected of reference.cases) it(`retains recorded custom-property fields (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const body = await convert(input), paragraphs = body.filter(node => node.localName === "p");
  assert.deepEqual(body.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), expected.fields.flatMap(() => ["begin", "separate", "end"]));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text.trim()), expected.fields.map(field => field.instruction.trim()));
  assert.ok(!body.some(node => node.localName === "fldSimple" || attr(node, "w:fldLock") !== undefined || attr(node, "w:dirty") !== undefined));
  assert.deepEqual(paragraphs.map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  for (const field of expected.fields) {
    const paragraph = paragraphs[field.paragraph]!, nodes = [...elements(paragraph)];
    const begin = nodes.findIndex(node => attr(node, "w:fldCharType") === "begin");
    const separate = nodes.findIndex(node => attr(node, "w:fldCharType") === "separate");
    const end = nodes.findIndex(node => attr(node, "w:fldCharType") === "end");
    assert.equal(nodes.slice(0, begin).filter(node => node.localName === "t").map(node => node.text).join("").length, field.start);
    assert.equal(nodes.slice(separate, end).filter(node => node.localName === "t").map(node => node.text).join(""), field.result);
    const run = paragraph.children.find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === field.result))!;
    const properties = [...elements(run)];
    assert.equal(attr(properties.find(node => node.localName === "rFonts")!, "w:ascii"), expected.font);
    assert.equal(attr(properties.find(node => node.localName === "sz")!, "w:val"), "36");
    assert.equal(attr(properties.find(node => node.localName === "color")!, "w:val"), "3466A3");
  }
});

it("keeps long named string values and XML entities in bounded storage", async t => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const entries = readZipArchiveEntries(fixture("odt-docx-custom-text-arial-linked"));
  const name = "N".repeat(16383) + "🚀 & Value", value = "a".repeat(4095) + "🚀 R&D <Q4> ".repeat(2000);
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  entries.set("content.xml", encode(decode(entries.get("content.xml")).replace("Audit Value", escape(name))));
  entries.set("meta.xml", encode(decode(entries.get("meta.xml")).replace("Audit Value", escape(name)).replace("Current value", escape(value))));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const body = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text.trim()), [`DOCPROPERTY "${name}"`]);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), `DocStartValue: ${value} end.DocEnd`);
});

it("looks up each date by name while sharing its data style", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const entries = readZipArchiveEntries(fixture("odt-docx-custom-date-arial-linked"));
  const content = decode(entries.get("content.xml"));
  const field = content.slice(content.indexOf("<text:user-defined"), content.indexOf("</text:user-defined>") + "</text:user-defined>".length);
  entries.set("content.xml", encode(content.replace(field, field + field.replace("Audit Value", "Second date"))));
  entries.set("meta.xml", encode(decode(entries.get("meta.xml")).replace("</office:meta>", '<meta:user-defined meta:name="Second date" meta:value-type="date">2024-05-06T07:08:09</meta:user-defined></office:meta>')));
  const body = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text.trim()), ['DOCPROPERTY "Audit Value"', 'DOCPROPERTY "Second date"']);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), "DocStartValue: 2020-01-02 03:04:052024-05-06 07:08:09 end.DocEnd");
});

it("preserves custom fields when no character styles are defined", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-custom-text-arial-linked"));
  entries.delete("styles.xml");
  const body = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text.trim()), ['DOCPROPERTY "Audit Value"']);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), "DocStartValue: Current value end.DocEnd");
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-custom-text-arial-linked"), saved = new TextEncoder().encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("DOCPROPERTY")) {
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
