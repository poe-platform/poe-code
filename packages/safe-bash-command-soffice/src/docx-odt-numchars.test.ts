import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/docx-odt-numchars/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const metadata = entries.has("meta.xml") ? [...elements(parseXml(decode(entries.get("meta.xml"))))] : [];
  return {entries, nodes, fields: nodes.filter(node => node.name === "text:character-count"),
    paragraphs: nodes.filter(node => node.name === "text:p").map(text),
    statistic: metadata.find(node => node.name === "meta:document-statistic")};
}

// Recorded direct WASM results, including qualified app.xml metadata controls.
// The live field follows stored ODT statistics, not arbitrary external ZIP edits.
for (const expected of reference.cases) it(`exports a live NUMCHARS field (${expected.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numchars/${expected.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const {fields, paragraphs, statistic, nodes} = inspect(await readFuseFile(fs, "/output/input.odt"));
    assert.equal(fields.length, 1);
    assert.equal(text(fields[0]!), expected.display);
    assert.deepEqual(fields[0]!.attributes, []);
    assert.deepEqual(fields[0]!.children, []);
    assert.deepEqual(paragraphs, ["One two three.", `Count: ${expected.display}`]);
    assert.equal(attr(statistic!, "meta:character-count"), String(expected.characterCount));
    const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, "fo:font-family"), "Arial");
  } finally {await fs.destroy();}
});

it("keeps SDK output linked to the ODT statistic across a metadata-only edit", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-numchars/complex.docx", import.meta.url)));
  const files = new Map<string, Uint8Array>([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {entries, fields} = inspect(files.get("/input.odt")!);
  assert.equal(fields.length, 1);
  assert.equal(text(fields[0]!), "22");
  entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"><office:meta><meta:document-statistic meta:character-count="${reference.metadataOnlyReread}"/></office:meta></office:document-meta>`));
  files.set("/edited.odt", createStoredZipArchive(Object.fromEntries(entries)));
  const reread = await runSofficeCli(["--convert-to", "docx", "/edited.odt"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.docx")!).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), ["NUMCHARS"]);
  assert.ok(nodes.some(node => node.localName === "t" && node.text === String(reference.metadataOnlyReread)));
  assert.deepEqual(files.get("/input.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 4))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(4))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const files = new Map<string, Uint8Array>([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return inspect(files.get("/input.odt")!);
}
for (const complex of [false, true]) it(`counts each field once, including empty and split caches (${complex})`, async () => {
  const prefix = "a".repeat(16383) + "🚀é ";
  const cache = run("7".repeat(17000), "<w:b/>") + run("77", "<w:i/>");
  const {fields, paragraphs, statistic, nodes} = await convert(`<w:p>${run(prefix)}${field(" numchars ", cache, complex)}${field("NUMCHARS", run(""), complex)}${run(" End")}</w:p>`);
  const expected = String(16383 + 3 + 2 + 4);
  assert.deepEqual(fields.map(text), [expected, expected]);
  assert.ok(fields.every(node => node.children.length === 0));
  assert.deepEqual(paragraphs, [`${prefix}${expected}${expected} End`]);
  assert.equal(attr(statistic!, "meta:character-count"), expected);
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, "fo:font-style"), complex ? "normal" : "italic");
});

it("counts body text and table paragraphs once without paragraph separators", async () => {
  const {fields, statistic} = await convert(`<w:p>${run("Body")}${field("NUMCHARS", run("77"), false)}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p>${run("Cell")}</w:p><w:p>${run("Next")}</w:p></w:tc></w:tr></w:tbl>`);
  assert.deepEqual(fields.map(text), ["13"]);
  assert.equal(attr(statistic!, "meta:character-count"), "13");
});

it("keeps character and word statistics together with independent field identities", async () => {
  const {fields, nodes, statistic, paragraphs} = await convert(`<w:p>${run("One two ")}${field("NUMWORDS", run("77"), true)}${run(" ")}${field("NUMCHARS", run("999"), false)}</w:p>`);
  assert.deepEqual(fields.map(text), ["11"]);
  assert.deepEqual(nodes.filter(node => node.name === "text:word-count").map(text), ["4"]);
  assert.equal(attr(statistic!, "meta:character-count"), "11");
  assert.equal(attr(statistic!, "meta:word-count"), "4");
  assert.deepEqual(paragraphs, ["One two 4 11"]);
});

it("keeps unknown, unsupported and oversized fields opaque", async () => {
  const instructions = ["UNKNOWN", "NUMWORDS extra", "NUMCHARS extra", "NUMCHARS \\* ROMAN", "NUMCHARS".padEnd(257)];
  const {fields, paragraphs} = await convert(`<w:p>${instructions.map(instruction => field(instruction, run("77"), false) + field(instruction, run("77"), true)).join("")}</w:p>`);
  assert.equal(fields.length, 0);
  assert.deepEqual(paragraphs, ["77".repeat(instructions.length * 2)]);
});

it("leaves NUMCHARS caches unchanged in the separate PDF, RTF and TXT routes", async () => {
  const {PdfDocument} = await import("@poe-code/pdf-ast");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-numchars/complex.docx", import.meta.url)));
  const files = new Map<string, Uint8Array>([["/input.docx", input]]);
  for (const format of ["pdf", "rtf", "txt"]) {
    const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get(`/input.${format}`)!;
    const value = format === "pdf" ? PdfDocument.load(output).getPage(0).extractText() : decode(output);
    assert.ok(value.includes("77"), value);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NUMCHARS export atomic and releases scratch storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-numchars/complex.docx", import.meta.url)));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:character-count")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
