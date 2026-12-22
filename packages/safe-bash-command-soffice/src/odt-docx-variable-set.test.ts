import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-variable-set/${id}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-variable-set/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; paragraph: string;
    fields: {instruction: string; result: string; start: number}[];
    bookmarks: {tag: string; offset: number; id: string; name?: string}[]}[];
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
// Recorded WASM exports: inspect the setter paragraph only. Later getter fields
// have separate ownership; numeric setters deliberately remain literal text.
for (const expected of reference.cases) it(`preserves variable setter semantics (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const body = await convert(input), paragraph = body.filter(node => node.localName === "p")[1]!;
  const fields: typeof expected.fields = [], bookmarks: typeof expected.bookmarks = [];
  let text = "", field: typeof fields[number] | undefined, separated = false;
  for (const node of elements(paragraph)) {
    if (node.localName === "fldChar") {
      const kind = attr(node, "fldCharType");
      if (kind === "begin") {assert.equal(field, undefined); field = {instruction: "", result: "", start: text.length}; separated = false;}
      if (kind === "separate") {assert.ok(field); separated = true;}
      if (kind === "end") {assert.ok(field); assert.ok(separated); fields.push(field); field = undefined;}
      assert.equal(attr(node, "fldLock"), undefined);
    }
    if (node.localName === "instrText") {assert.ok(field); field.instruction += node.text;}
    if (node.localName === "t") {text += node.text; if (field && separated) field.result += node.text;}
    if (node.localName === "bookmarkStart" || node.localName === "bookmarkEnd") {
      bookmarks.push({tag: node.localName, offset: text.length, id: attr(node, "id")!, ...(attr(node, "name") === undefined ? {} : {name: attr(node, "name")!})});
    }
  }
  assert.equal(field, undefined);
  assert.deepEqual(fields, expected.fields);
  assert.deepEqual(bookmarks, expected.bookmarks);
  assert.equal(text, expected.paragraph);
  for (const run of paragraph.children.filter(node => node.localName === "r")) {
    const nodes = [...elements(run)];
    if (!nodes.some(node => node.localName === "t" && node.text === "OldSet")) continue;
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "ascii"), expected.font);
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "val"), "36");
    assert.equal(attr(nodes.find(node => node.localName === "color")!, "val"), "3466A3");
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});
}
it("streams large UTF-8 assignments and caches without style definitions", async t => {
  const value = "a".repeat(2047) + '🚀 R&D <draft> "quoted" '.repeat(1000), cached = "Cached & ".repeat(3000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const body = await convert(document(`<text:variable-set text:name="AuditVar" office:value-type="string" office:string-value="${escape(value)}">${escape(cached)}</text:variable-set>`));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), [` SET AuditVar "${value.replaceAll('"', '\\"')}" `, ' REF "AuditVar" ']);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), cached + cached);
});
it("keeps empty assignments and bookmark IDs separate from authored bookmarks", async () => {
  const body = await convert(document('<text:bookmark text:name="Before"/><text:variable-set text:name="Empty" office:value-type="string" office:string-value=""/><text:variable-set text:name="Hidden" office:value-type="string" office:string-value="secret" text:display="none">stale</text:variable-set>after'));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), [' SET Empty "" ', ' REF "Empty" ', ' SET Hidden "secret" ']);
  assert.deepEqual(body.filter(node => node.localName === "bookmarkStart").map(node => attr(node, "id")), ["0", "1", "2"]);
  assert.deepEqual(body.filter(node => node.localName === "bookmarkEnd").map(node => attr(node, "id")), ["0", "1", "2"]);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), "after");
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-variable-text-arial-visible"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("> SET ")) {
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

for (const visible of [true, false]) it(`reopens ${visible ? "visible" : "hidden"} assignments with recorded display semantics`, async () => {
  const input = fixture(`odt-docx-variable-text-arial-${visible ? "visible" : "hidden"}`);
  const files = new Map([["/input.odt", input]]);
  const saved = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(saved.exitCode, 0, saved.stderr);
  const reopened = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(reopened.exitCode, 0, reopened.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const {glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `DocStartSet: ${visible ? "CurrentValue" : ""} end.DocEnd`);
  assert.ok(glyphs.every(glyph => glyph.fontSize === 18));
  assert.deepEqual(files.get("/input.odt"), input);
});
