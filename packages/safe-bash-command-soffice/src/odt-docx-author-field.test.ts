import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDocument} from "pdf-lib";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-author-metadata/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-author-metadata/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; kind: string; paragraphs: string[]}[];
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
function authorField(body: XmlElement[], expected: string, offset = 7) {
  const paragraph = body.filter(node => node.localName === "p")[1]!;
  const nodes = [...elements(paragraph)];
  assert.deepEqual(body.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), ["begin", "separate", "end"]);
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text.trim()), ["AUTHOR"]);
  assert.ok(!body.some(node => node.localName === "fldSimple" || attr(node, "w:fldLock") !== undefined || attr(node, "w:dirty") !== undefined));
  const begin = nodes.findIndex(node => attr(node, "w:fldCharType") === "begin");
  const separate = nodes.findIndex(node => attr(node, "w:fldCharType") === "separate");
  const end = nodes.findIndex(node => attr(node, "w:fldCharType") === "end");
  assert.equal(nodes.slice(0, begin).filter(node => node.localName === "t").map(node => node.text).join("").length, offset);
  assert.equal(nodes.slice(separate, end).filter(node => node.localName === "t").map(node => node.text).join(""), expected);
  return paragraph.children.find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === expected))!;
}
// The attached LibreOffice WASM 2.7.2 exports have one complex AUTHOR field in
// paragraph 2 at offset 7. Fixed fields retain their caches; metadata-only and absent cases have no fields.
for (const expected of reference.cases) it(`preserves recorded WASM author-field semantics (${expected.id})`, async () => {
  const body = await convert(fixture(expected.id));
  assert.deepEqual(body.filter(node => node.localName === "p").map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  if (expected.kind === "linked" || expected.kind === "fixed") {
    const run = authorField(body, expected.kind === "fixed" ? "Cached Author" : "Original Author");
    const font = [...elements(run)].find(node => node.localName === "rFonts")!;
    const family = expected.id.includes("arial") ? "Arial" : expected.id.includes("times") ? "Times New Roman" : "Courier New";
    assert.equal(attr(font, "w:ascii"), family);
  } else assert.ok(!body.some(node => ["fldSimple", "fldChar", "instrText"].includes(node.localName)));
});

for (const fixed of [false, true]) for (const empty of [false, true]) it(`retains styled ${fixed ? "fixed" : "linked"} AUTHOR fields with ${empty ? "empty" : "stale"} caches`, async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-authorship-author-arial-linked"));
  const style = '<style:style style:name="AuthorRun" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" fo:color="#123456"/></style:style>';
  let content = decode(entries.get("content.xml")).replace("</office:automatic-styles>", style + "</office:automatic-styles>");
  content = content.replace('<text:initial-creator text:fixed="false">Cached Author</text:initial-creator>', `<text:span text:style-name="AuthorRun">${empty ? `<text:initial-creator${fixed ? ' text:fixed="1"' : ""}/>` : `<text:initial-creator${fixed ? ' text:fixed="true"' : ""}>Cached Author</text:initial-creator>`}</text:span>`);
  entries.set("content.xml", encode(content));
  const body = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const run = authorField(body, fixed ? empty ? "" : "Cached Author" : "Original Author"), nodes = [...elements(run)];
  assert.ok(nodes.some(node => node.localName === "b"));
  assert.ok(nodes.some(node => node.localName === "i"));
  assert.equal(attr(nodes.find(node => node.localName === "color")!, "w:val"), "123456");
});

it("keeps a missing author empty while preserving the live field", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-authorship-author-arial-linked"));
  entries.delete("meta.xml");
  authorField(await convert(createStoredZipArchive(Object.fromEntries(entries))), "");
});

it("escapes large author results through bounded storage", async t => {
  const author = "a".repeat(4095) + '🚀 R&D <Q4> "draft" '.repeat(1000) + "  ";
  const entries = readZipArchiveEntries(fixture("odt-docx-authorship-author-arial-linked"));
  entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"><office:meta><meta:initial-creator>${author.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</meta:initial-creator></office:meta></office:document-meta>`));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  authorField(await convert(createStoredZipArchive(Object.fromEntries(entries))), author);
});

it("preserves author fields without style definitions", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-authorship-author-arial-linked"));
  entries.delete("styles.xml");
  authorField(await convert(createStoredZipArchive(Object.fromEntries(entries))), "Original Author");
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-authorship-author-arial-linked"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("> AUTHOR </w:instrText>")) {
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

for (const kind of ["linked", "fixed"]) it(`retains original-author metadata when rereading the ${kind} DOCX as PDF`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = fixture(`odt-docx-authorship-author-arial-${kind}`);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    for (const [source, format] of [["/input.odt", "docx"], ["/input.docx", "pdf"]]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format!, source!]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
    }
    assert.equal((await PDFDocument.load(await readFuseFile(fs, "/input.pdf"))).getAuthor(), "Original Author");
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});
