import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-user-variables/field-reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-user-variables/${name}.odt`, import.meta.url)));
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
    return readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`preserves recorded WASM user fields (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const entries = await convert(input);
  const body = [...elements(parseXml(decode(entries.get("word/document.xml"))))];
  const paragraphs = body.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), expected.fields.map(field => field.instruction));
  assert.deepEqual(body.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), expected.fields.flatMap(() => ["begin", "separate", "end"]));
  assert.ok(!body.some(node => node.localName === "fldSimple" || attr(node, "w:fldLock") !== undefined));
  for (const [index, field] of expected.fields.entries()) {
    const nodes = [...elements(paragraphs[field.paragraph]!)];
    const begins = nodes.flatMap((node, at) => attr(node, "w:fldCharType") === "begin" ? [at] : []);
    const begin = begins[index]!;
    const separate = nodes.findIndex((node, at) => at > begin && attr(node, "w:fldCharType") === "separate");
    const end = nodes.findIndex((node, at) => at > separate && attr(node, "w:fldCharType") === "end");
    assert.equal(nodes.slice(0, begin).filter(node => node.localName === "t").map(node => node.text).join("").length, field.start);
    assert.equal(nodes.slice(separate, end).filter(node => node.localName === "t").map(node => node.text).join(""), field.result);
    const resultRun = paragraphs[field.paragraph]!.children.find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === field.result))!;
    assert.equal(attr([...elements(resultRun)].find(node => node.localName === "rFonts")!, "w:ascii"), expected.font);
  }
  const settings = [...elements(parseXml(decode(entries.get("word/settings.xml"))))];
  assert.deepEqual(settings.filter(node => node.localName === "docVar").map(node => ({name: attr(node, "w:name"), val: attr(node, "w:val")})), expected.docVars);
});

for (const value of ["", 'R&D <名> 🚀'.repeat(3000)]) it(`refreshes empty and large styled values (${value.length} characters)`, async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const entries = readZipArchiveEntries(fixture("string-arial-get"));
  const escaped = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const style = '<style:style style:name="UserRun" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" fo:color="#123456"/></style:style>';
  let content = decode(entries.get("content.xml")).replace('office:string-value="CurrentValue"', `office:string-value="${escaped}"`);
  content = content.replace("</office:automatic-styles>", style + "</office:automatic-styles>");
  content = content.replace('<text:user-field-get text:name="AuditUser">OldOne</text:user-field-get>', '<text:span text:style-name="UserRun"><text:user-field-get text:name="AuditUser"/></text:span>');
  entries.set("content.xml", encode(content));
  const result = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const body = [...elements(parseXml(decode(result.get("word/document.xml"))))];
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), [" DOCVARIABLE AuditUser "]);
  const run = body.find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === value))!;
  const properties = [...elements(run)];
  assert.ok(properties.some(node => node.localName === "b"));
  assert.ok(properties.some(node => node.localName === "i"));
  assert.equal(attr(properties.find(node => node.localName === "color")!, "w:val"), "123456");
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("string-arial-repeated"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes(" DOCVARIABLE ")) {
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
