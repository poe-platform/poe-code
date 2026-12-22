import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-index-marks/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const fixture = (base: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-index-marks/${base}.docx`, import.meta.url)));

async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/", "/input.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/input.odt")).get("content.xml")), {retainContent: true});
  } finally {await fs.destroy();}
}

function inspect(document: XmlElement) {
  const paragraphs: string[] = [], marks: {name: string; attributes: Record<string, string>; paragraph: number; offset: number}[] = [];
  for (const paragraph of [...elements(document)].filter(node => node.name === "text:p")) {
    let text = "";
    const walk = (node: XmlElement) => {
      if (node.name.startsWith("text:alphabetical-index-mark")) marks.push({name: node.name,
        attributes: Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value])), paragraph: paragraphs.length, offset: text.length});
      if (node.name === "text:s") text += " ".repeat(Number(attr(node, "text:c") ?? 1));
      else if (node.name === "text:tab") text += "\t";
      else if (node.name === "text:line-break") text += "\n";
      else for (const part of node.content) {
        if (part.kind === "element") walk(part);
        else if (part.kind === "text") text += part.text;
      }
    };
    walk(paragraph); paragraphs.push(text);
  }
  return {paragraphs, marks};
}

// Exact saved DOCXs and compact ODT observations from the recorded WASM oracle.
// Colon keys stay whole; main-entry and range source semantics are not reconstructed.
for (const {base, inputSHA256, paragraphs, marks} of reference.cases) it(`imports recorded XE anchors for ${base}`, async () => {
  const input = fixture(base);
  assert.equal(createHash("sha256").update(input).digest("hex"), inputSHA256);
  const document = await convert(input);
  assert.deepEqual(inspect(document), {paragraphs, marks});
  const nodes = [...elements(document)];
  for (const span of nodes.filter(node => node.name === "text:span" && node.text.trim())) {
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-family"), "Arial");
    assert.equal(attr(properties, "fo:font-size"), "12pt");
  }
});

it("retains the recorded range cache through the file CLI", async () => {
  const {base, paragraphs, marks} = reference.cases.at(-1)!;
  assert.deepEqual(inspect(await convert(fixture(base), true)), {paragraphs, marks});
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 6))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(6))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
const source = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});

for (const complex of [false, true]) it(`retains adjacent, empty and styled cached XE anchors (${complex})`, async () => {
  const document = await convert(source(field('XE "First"', "", complex) + run("é🍑 ")
    + field('XE "Fruit:Fresh:Apricot"', run("Alpha", "<w:b/>") + run("Beta", "<w:i/>"), complex)
    + field('XE "Last"', "", complex) + field('XE "Adjacent"', "", complex)
    + '</w:p><w:p>' + field('XE "Only"', "", complex)));
  const {paragraphs, marks} = inspect(document);
  assert.deepEqual(paragraphs, ["é🍑 AlphaBeta", ""]);
  assert.deepEqual(marks.map(mark => [mark.attributes["text:key1"], mark.paragraph, mark.offset]),
    [["First", 0, 0], ["Fruit:Fresh:Apricot", 0, 4], ["Last", 0, 13], ["Adjacent", 0, 13], ["Only", 1, 0]]);
  const nodes = [...elements(document)];
  for (const [value, property] of [["Alpha", "fo:font-weight"], ["Beta", "fo:font-style"]]) {
    const span = nodes.find(node => node.name === "text:span" && node.text === value)!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, property!), value === "Alpha" ? "bold" : "italic");
  }
});

for (const complex of [false, true]) it(`keeps unsupported XE instructions opaque (${complex})`, async () => {
  const instructions = ['XE', 'XE "Unclosed', 'XE "Apricot" extra', 'XE "Apricot" \\x', 'XE "Apricot"'.padEnd(257)];
  assert.deepEqual(inspect(await convert(source(instructions.map(instruction => field(instruction, run("Cache"), complex)).join("")))),
    {paragraphs: ["Cache".repeat(instructions.length)], marks: []});
});

it("streams a large styled range cache with bounded reads and writes", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const cache = "é🍑 & ".repeat(5000);
  const {paragraphs, marks} = inspect(await convert(source(run("Before ") + field('XE "Fruit"', run(cache), true) + run(" After"))));
  assert.deepEqual(paragraphs, ["Before " + cache + " After"]);
  assert.deepEqual(marks.map(mark => mark.offset), [7]);
});

for (const complex of [false, true]) it(`escapes an XE key without displaying it (${complex})`, async () => {
  const key = 'Fruit:&<>"\\🍑';
  const instruction = `XE "${key.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const {paragraphs, marks} = inspect(await convert(source(run("Before ") + field(instruction, "", complex) + run("After"))));
  assert.deepEqual(paragraphs, ["Before After"]);
  assert.deepEqual(marks.map(mark => [mark.attributes, mark.offset]), [[{"text:string-value": " ", "text:key1": key}, 7]]);
});

it("retains a complex XE with no separator once at its empty anchor", async () => {
  const body = field('XE "Apricot"', "", true).replace('<w:r><w:fldChar w:fldCharType="separate"/></w:r>', "");
  const {paragraphs, marks} = inspect(await convert(source(run("Before ") + body + run("After"))));
  assert.deepEqual(paragraphs, ["Before After"]);
  assert.deepEqual(marks.map(mark => [mark.attributes["text:key1"], mark.offset]), [["Apricot", 7]]);
});

for (const mode of ["storage failure", "cancel", "output limit"] as const) it(`keeps XE export atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-index-marks-range"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<text:alphabetical-index-mark")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const tracked = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: tracked,
      signal: controller.signal, ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.equal(scratch.size, 0);
  } finally {await fs.destroy();}
});
