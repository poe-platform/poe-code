import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-mergefield/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return {nodes, fields: nodes.filter(node => node.name === "text:database-display"), body: text(nodes.find(node => node.name === "office:text")!)};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Initial ODT preserves database-display; even reference ODT flattens on DOCX
// reload with empty database/table identity. No live oracle or database I/O.
for (const reference of references) it(`preserves body MERGEFIELD: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-mergefield/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {fields, body} = inspect(await readFuseFile(fs, "/output/source.odt"));
    assert.equal(fields.length, 1);
    assert.deepEqual(Object.fromEntries(fields[0]!.attributes.map(attribute => [attribute.name, attribute.value])), Object.fromEntries(Object.entries(reference.attributes).map(([name, value]) => [`text:${name}`, value])));
    assert.equal(text(fields[0]!), reference.cache);
    assert.equal(fields[0]!.children.length, 0, "Writer imports presentation as direct character data");
    assert.ok(body.includes("Decision: Ada Lovelace End."), body);
    const files = new Map([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.deepEqual(files.get("/source.txt"), encode(reference.txt));
    const pdfResult = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(pdfResult.exitCode, 0, pdfResult.stderr);
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), reference.pages);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return inspect(files.get("/source.odt")!);
}
for (const complex of [false, true]) it(`keeps split merge caches, adjacent fields, escaped names and placement (${complex})`, async () => {
  const cache = "a".repeat(16383) + "🚀 & <old>";
  const {nodes, fields, body} = await convert(run("Before ") + field(' MERGEFIELD "R&D <Name>" \\* MERGEFORMAT ', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex) + field('MERGEFIELD Other', run("Other"), complex) + field('TITLE', run("Title"), complex) + run(" After"));
  assert.equal(fields.length, 2);
  assert.equal(text(fields[0]!), cache);
  assert.equal(fields[0]!.children.length, 0);
  assert.equal(attr(fields[0]!, "text:column-name"), "R&D <Name>");
  assert.equal(attr(fields[1]!, "text:column-name"), "Other");
  assert.equal(nodes.filter(node => node.name === "text:title").length, 1);
  assert.equal(body, `Before ${cache}OtherTitle After`);
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:font-weight"), "normal");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
});

it("leaves malformed, unsupported and oversized merge instructions as cached text", async () => {
  const instructions = ['MERGEFIELD', 'MERGEFIELD ""', 'MERGEFIELD "Unclosed', 'MERGEFIELD "Name"extra', 'MERGEFIELD Name extra', 'MERGEFIELD Name \\* Upper', 'MERGEFIELD Name'.padEnd(257)];
  const {fields, body} = await convert(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.equal(fields.length, 0);
  assert.equal(body, "Cache".repeat(instructions.length * 2));
});

it("bounds merge instruction accumulation and resets field identity", async () => {
  const {DocxBodyFields, docxBodyField} = await import("./docx-body-fields.js");
  assert.equal(docxBodyField(' mergefield "Family Name" \\* mergeformat '.padEnd(256)), "MERGEFIELD");
  const fields = new DocxBodyFields();
  fields.marker("begin", 17);
  fields.addInstruction('MERGEFIELD "Family ');
  fields.addInstruction('Name"');
  assert.equal(fields.marker("separate"), false);
  assert.deepEqual(fields.document, {name: "database-display", column: "Family Name", id: 17, fixed: false});
  assert.equal(fields.suppress, false);
  fields.marker("end");
  assert.equal(fields.document, undefined);
  for (const nested of [false, true]) {
    fields.marker("begin");
    fields.addInstruction("MERGEFIELD Name");
    if (nested) { fields.marker("begin"); fields.addInstruction("PAGE"); fields.marker("end"); }
    else fields.addInstruction(" ".repeat(10000));
    fields.marker("separate");
    assert.equal(fields.document, undefined);
    assert.equal(fields.suppress, false);
    fields.marker("end");
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps merge export atomic and releases scratch storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-mergefield/quoted-body-complex.docx", import.meta.url)));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:database-display")) {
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
