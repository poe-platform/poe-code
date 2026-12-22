import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-bibliography/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const archive = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    assert.ok(![...archive.keys()].some(name => name.startsWith("customXml/")));
    return parseXml(decode(archive.get("word/document.xml")));
  } finally {await fs.destroy();}
}

function inspect(document: XmlElement) {
  const paragraphs: string[] = [], fields: {instruction: string; result: string; paragraph: number; start: number; end: number}[] = [];
  for (const paragraph of [...elements(document)].filter(node => node.localName === "p")) {
    let text = "", field: typeof fields[number] | undefined, separated = false;
    for (const node of elements(paragraph)) {
      if (node.localName === "fldChar") {
        const kind = attr(node, "fldCharType");
        if (kind === "begin") {assert.equal(field, undefined); field = {instruction: "", result: "", paragraph: paragraphs.length, start: text.length, end: 0}; separated = false;}
        if (kind === "separate") {assert.ok(field); assert.equal(separated, false); separated = true;}
        if (kind === "end") {assert.ok(field); assert.ok(separated); field.end = text.length; fields.push(field); field = undefined;}
        assert.equal(attr(node, "fldLock"), undefined);
      }
      if (node.localName === "instrText") {assert.ok(field); assert.equal(separated, false); field.instruction += node.text;}
      if (node.localName === "t") {text += node.text; if (field) {assert.ok(separated); field.result += node.text;}}
    }
    assert.equal(field, undefined);
    paragraphs.push(text);
  }
  return {paragraphs, fields};
}

for (const {name, sha256, ...expected} of reference.cases) it(`exports recorded bibliography fields (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-bibliography/${name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
  const document = await convert(input);
  assert.deepEqual(inspect(document), expected);
  for (const run of [...elements(document)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t"))) {
    const nodes = [...elements(run)];
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "ascii"), "Arial");
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "val"), "24");
  }
});

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
function fixture(body: string, styles = "") {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});
}
it("keeps adjacent repeated fields separate and preserves surrounding formatting through the file API", async () => {
  const mark = '<text:bibliography-mark text:identifier="Same" text:title="Title">stale</text:bibliography-mark>';
  const document = await convert(fixture(`Before <text:span text:style-name="bold">${mark}${mark}</text:span> after`, '<style:style style:name="bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>'), true);
  assert.deepEqual(inspect(document), {paragraphs: ["Before TitleTitle after"], fields: [
    {instruction: ' CITATION  "Same"', result: "Title", paragraph: 0, start: 7, end: 12},
    {instruction: ' CITATION  "Same"', result: "Title", paragraph: 0, start: 12, end: 17}
  ]});
  for (const run of [...elements(document)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t"))) {
    assert.equal([...elements(run)].some(node => node.localName === "b"), run.children.some(node => node.localName === "t" && node.text === "Title"));
  }
});

it("streams Unicode identifiers and titles and retains empty field ranges without styles", async t => {
  const identifier = "é".repeat(2047) + "🚀&" + "杏".repeat(4096), title = "A&B <draft> 🚀 ".repeat(1000);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {assert.ok(size <= 16384); return read.call(this, position, size);});
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);});
  const document = await convert(fixture(`<text:bibliography-mark text:identifier="${escape(identifier)}" text:title="${escape(title)}">old</text:bibliography-mark><text:bibliography-mark text:identifier="Empty"/>after`));
  assert.deepEqual(inspect(document), {paragraphs: [title + "after"], fields: [
    {instruction: ` CITATION  "${identifier}"`, result: title, paragraph: 0, start: 0, end: title.length},
    {instruction: ' CITATION  "Empty"', result: "", paragraph: 0, start: title.length, end: title.length}
  ]});
});
