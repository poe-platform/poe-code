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
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-variable-get.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; paragraph: string;
    fields: {instruction: string; result: string; start: number}[];
    reopened: string}[];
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
// Compact recorded LibreOffice WASM expectations; no reference runtime in tests.
for (const expected of reference.cases) it(`preserves variable getter semantics (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const body = await convert(input), paragraph = body.filter(node => node.localName === "p")[2]!;
  const fields: typeof expected.fields = [];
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
  }
  assert.equal(field, undefined);
  assert.deepEqual(fields, expected.fields);
  assert.ok(![...elements(paragraph)].some(node => node.localName === "bookmarkStart"));
  assert.equal(text, expected.paragraph);
  for (const run of paragraph.children.filter(node => node.localName === "r")) {
    const nodes = [...elements(run)];
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "ascii"), expected.font);
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "val"), "36");
    assert.equal(attr(nodes.find(node => node.localName === "color")!, "val"), "3466A3");
  }
  const files = new Map([["/input.odt", input]]);
  const saved = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(saved.exitCode, 0, saved.stderr);
  const reopened = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(reopened.exitCode, 0, reopened.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const {glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.reopened);
});
const encode = (text: string) => new TextEncoder().encode(text);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
it("streams declared getter names and caches without styles or a local value type", async t => {
  const name = "a".repeat(2047) + '🚀 R&D <draft> "quoted" '.repeat(500), cached = "Cached & ".repeat(3000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const body = await convert(document(`<text:variable-decls><text:variable-decl text:name="${escape(name)}" office:value-type="string"/></text:variable-decls><text:p><text:variable-get text:name="${escape(name)}">${escape(cached)}</text:variable-get></text:p>`));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), [` REF "${name.replaceAll('"', '\\"')}" `]);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), cached);
});
it("preserves empty getters and infers a getter type from its preceding setter", async () => {
  const body = await convert(document('<text:p><text:variable-set text:name="Empty" office:value-type="string" office:string-value="value" text:display="none"/><text:variable-get text:name="Empty"/><text:variable-get text:name="Number" office:value-type="float">3.50</text:variable-get>after</text:p>'));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), [' SET Empty "value" ', ' REF "Empty" ']);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), "3.50after");
  assert.equal(body.filter(node => node.localName === "bookmarkStart").length, 1);
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-variable-text-arial-hidden-get"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("> REF ")) {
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
