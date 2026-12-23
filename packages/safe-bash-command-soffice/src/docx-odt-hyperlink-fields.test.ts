import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {docxHyperlinkInstruction, DocxBodyFields} from "./docx-body-fields.js";
import reference from "./fixtures/docx-odt-hyperlink-fields/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  if (node.name === "text:tab") return "\t";
  if (node.name === "text:line-break") return "\n";
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function inspect(output: Uint8Array) {
  return [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
}

for (const expected of reference.odt) it(`matches recorded WASM body links and boundaries: ${expected.file}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hyperlink-fields/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous"));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const nodes = inspect(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(nodes.filter(node => node.name === "text:a").map(node => ({href: attr(node, "xlink:href"), text: text(node)})), expected.links);
    assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), expected.paragraphs);
    assert.equal(attr(nodes.find(node => node.name === "text:bookmark-start")!, "text:name"), "Topic");
    assert.equal(attr(nodes.find(node => node.name === "text:bookmark-end")!, "text:name"), "Topic");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const expected of reference.txt) it(`preserves recorded TXT bytes: ${expected.file}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hyperlink-fields/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.txt"), encode(expected.text));
  assert.deepEqual(files.get("/source.docx"), input);
});

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
const field = (instruction: string, result: string, complex: boolean) => complex
  ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + `<w:r><w:instrText xml:space="preserve">${escape(instruction.slice(0, 7))}</w:instrText></w:r>`
    + `<w:r><w:instrText xml:space="preserve">${escape(instruction.slice(7))}</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>`
    + result + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  : `<w:fldSimple w:instr="${escape(instruction)}">${result}</w:fldSimple>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

for (const complex of [false, true]) it(`keeps styled field results and adjacent targets separate in table cells (${complex})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch hyperlinks");});
  const uri = 'https://example.org/café?q=one&lang=en#part';
  const source = document('<w:tbl><w:tr><w:tc><w:p>' + run("Before ")
    + field(`HYPERLINK "${uri}"`, run("Open ", '<w:b/><w:color w:val="123456"/>') + field("UNKNOWN", run("guide", "<w:i/>"), complex), complex)
    + run(" between ") + field('HYPERLINK "https://example.org/other"', run("Second"), complex)
    + field('HYPERLINK "https://example.org/empty"', "", complex) + run(" after.")
    + '</w:p></w:tc></w:tr></w:tbl>');
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = inspect(files.get("/source.odt")!), links = nodes.filter(node => node.name === "text:a");
  assert.deepEqual(links.map(node => [attr(node, "xlink:href"), text(node)]), [[uri, "Open "], [uri, "guide"], ["https://example.org/other", "Second"]]);
  assert.equal(text(nodes.find(node => node.name === "table:table-cell")!), "Before Open guide between Second after.");
  const properties = links.map(link => nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(link.children[0]!, "text:style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, "fo:font-weight"), "bold");
  assert.equal(attr(properties[0]!, "fo:color"), "#123456");
  assert.equal(attr(properties[1]!, "fo:font-style"), "italic");
  assert.deepEqual(files.get("/source.docx"), source);
  assert.equal(fetch.mock.callCount(), 0);
});

it("parses bounded quoted destinations and local targets without interpreting URI contents", () => {
  for (const [instruction, expected] of [
    [' hyperlink "https://example.org/a?x=1&y=2#part" ', "https://example.org/a?x=1&y=2#part"],
    ['HYPERLINK https://example.org/a', "https://example.org/a"],
    ['HYPERLINK "https://example.org/a path" \\* MERGEFORMAT', "https://example.org/a path"],
    ['HYPERLINK \\l "Topic"', "#Topic"],
    ['HYPERLINK "" \\l Topic', "#Topic"],
    ['HYPERLINK "https://example.org/a?q=1" \\l "Topic"', "https://example.org/a?q=1#Topic"],
    ['HYPERLINK "https://example.org/a?quote=\\"yes\\""', 'https://example.org/a?quote="yes"'],
    ['HYPERLINK "https://example.org/a"'.padEnd(256), "https://example.org/a"]
  ]) assert.equal(docxHyperlinkInstruction(instruction!), expected);
  for (const instruction of ['HYPERLINK', 'HYPERLINK ""', 'HYPERLINK "unfinished', 'HYPERLINK "url"tail', 'HYPERLINK "url" other', 'HYPERLINK \\l', 'HYPERLINK \\l ""', 'HYPERLINK "url" \\unknown', 'HYPERLINK "a\0b"', 'HYPERLINK "url"'.padEnd(257)])
    assert.equal(docxHyperlinkInstruction(instruction), undefined, instruction);
  const fields = new DocxBodyFields();
  fields.marker("begin"); fields.addInstruction('HYPERLINK "https://example.org"');
  assert.equal(fields.hyperlink, undefined);
  fields.marker("separate");
  assert.equal(fields.hyperlink, "https://example.org");
  fields.marker("begin"); fields.addInstruction("UNKNOWN"); fields.marker("separate"); fields.marker("end");
  assert.equal(fields.hyperlink, "https://example.org");
  fields.marker("end");
  assert.equal(fields.hyperlink, undefined);
});

it("keeps oversized and malformed field caches inert", async () => {
  const instructions = ['HYPERLINK "' + "x".repeat(257) + '"', 'HYPERLINK "unterminated', 'HYPERLINK \\l'];
  const source = document('<w:p>' + instructions.flatMap(instruction => [false, true].map(complex => field(instruction, run("Cache"), complex))).join("") + '</w:p>');
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = inspect(files.get("/source.odt")!);
  assert.equal(nodes.filter(node => node.name === "text:a").length, 0);
  assert.equal(text(nodes.find(node => node.name === "text:p")!), "Cache".repeat(6));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps field output atomic and releases scratch storage (${mode})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = document('<w:p>' + field('HYPERLINK "https://example.org/guide?topic=one&lang=en#part"', run("Open guide"), true) + '</w:p>');
  const saved = encode("previous ODT");
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:a ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
