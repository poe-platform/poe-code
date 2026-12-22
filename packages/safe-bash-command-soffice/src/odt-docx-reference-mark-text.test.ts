import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-reference-mark-text/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-reference-mark-text/${id}.odt`, import.meta.url)));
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

// Recorded WASM point-reference fields and unused-mark/plain controls.
for (const expected of reference.cases) it(`preserves point reference-mark text fields (${expected.id})`, async () => {
  const body = await convert(fixture(expected.id));
  const paragraphs = body.filter(node => node.localName === "p");
  const fields: {paragraph: number; start: number; instruction: string; result: string}[] = [];
  const bookmarks: {tag: string; paragraph: number; offset: number; attrs: Record<string, string>}[] = [];
  for (const [paragraph, node] of paragraphs.entries()) {
    let text = "", field: typeof fields[number] | undefined, separated = false;
    for (const child of elements(node)) {
      if (child.localName === "fldChar") {
        const kind = attr(child, "fldCharType");
        if (kind === "begin") {assert.equal(field, undefined); field = {paragraph, start: text.length, instruction: "", result: ""}; separated = false;}
        if (kind === "separate") {assert.ok(field); separated = true;}
        if (kind === "end") {assert.ok(field); assert.ok(separated); fields.push(field); field = undefined;}
        assert.equal(attr(child, "fldLock"), undefined);
      }
      if (child.localName === "instrText") {assert.ok(field); field.instruction += child.text;}
      if (child.localName === "t") {text += child.text; if (field && separated) field.result += child.text;}
      if (["bookmarkStart", "bookmarkEnd"].includes(child.localName)) bookmarks.push({tag: child.localName, paragraph, offset: text.length, attrs: Object.fromEntries(child.attributes.map(attribute => [attribute.localName, attribute.value]))});
    }
    assert.equal(field, undefined);
    assert.equal(text, expected.paragraphs[paragraph]);
  }
  assert.deepEqual(fields, expected.fields);
  assert.deepEqual(bookmarks, expected.bookmarks);
  assert.ok(!body.some(node => node.localName === "hyperlink"));
  for (const field of fields) for (const run of paragraphs[field.paragraph]!.children.filter(node => node.localName === "r")) {
    const properties = [...elements(run)];
    assert.equal(attr(properties.find(node => node.localName === "rFonts")!, "ascii"), expected.font);
    assert.equal(attr(properties.find(node => node.localName === "sz")!, "val"), "36");
    assert.equal(attr(properties.find(node => node.localName === "color")!, "val"), "3466A3");
  }
});

function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}

it("keeps repeated point references distinct from ordinary bookmarks", async () => {
  const body = await convert(document('<text:p><text:bookmark text:name="later"/><text:reference-ref text:ref-name="later" text:reference-format="text"/> / <text:reference-ref text:ref-name="later" text:reference-format="text">Old</text:reference-ref></text:p><text:p><text:reference-mark text:name="later"/>Target</text:p>'));
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), [" REF Ref_later \\h ", " REF Ref_later \\h "]);
  assert.deepEqual(body.filter(node => node.localName === "bookmarkStart").map(node => attr(node, "name")), ["later", "Ref_later"]);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), " / OldTarget");
});

it("leaves unsupported formats, ranges, missing targets and unnamed references as cached text", async () => {
  const body = await convert(document('<text:p><text:reference-mark text:name="point"/><text:reference-ref text:ref-name="point" text:reference-format="direction">99</text:reference-ref><text:reference-ref text:reference-format="text">Old</text:reference-ref><text:reference-ref text:ref-name="missing" text:reference-format="text">Missing</text:reference-ref><text:reference-ref text:ref-name="range" text:reference-format="text">Range</text:reference-ref><text:reference-mark-start text:name="range"/>Target<text:reference-mark-end text:name="range"/></text:p>'));
  assert.ok(!body.some(node => ["instrText", "bookmarkStart", "bookmarkEnd"].includes(node.localName)));
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), "99OldMissingRangeTarget");
});

it("escapes point names and caches across bounded storage chunks", async t => {
  const key = "r".repeat(16383) + "&amp;🚀", cached = "7".repeat(17000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const body = await convert(document(`<text:p><text:reference-mark text:name="${key}"/><text:reference-ref text:reference-format="text" text:ref-name="${key}">${cached}</text:reference-ref></text:p>`));
  const target = attr(body.find(node => node.localName === "bookmarkStart")!, "name");
  assert.equal(target, "Ref_" + "r".repeat(16383) + "&🚀");
  assert.ok(body.some(node => node.localName === "instrText" && node.text === ` REF ${target} \\h `));
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), cached);
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps point reference-mark fields atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-reference-mark-text-arial-point"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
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
