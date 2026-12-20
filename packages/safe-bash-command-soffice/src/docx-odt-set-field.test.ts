import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-set-field/expected.json" with {type: "json"};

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
  return {root, nodes, fields: nodes.filter(node => node.name === "text:variable-set"), declarations: nodes.filter(node => node.name === "text:variable-decl"), paragraphs: nodes.filter(node => node.name === "text:p").map(text)};
}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// DomainMapper_Impl::handleFieldSet creates a hidden string SetExpression;
// txtflde.cxx FIELD_ID_VARIABLE_SET exports its authored content, not its cache.
// Actual DOCX rereads restored SET and the two assignments in source order.
for (const reference of references) it(`retains hidden string assignments: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-set-field/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {root, fields, declarations, paragraphs} = inspect(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(declarations.map(attributes), reference.declarations);
    assert.deepEqual(fields.map(attributes), reference.assignments);
    for (const field of fields) {assert.equal(text(field), ""); assert.equal(field.children.length, 0);}
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(paragraphs[0], "Field 1:  End.");
    assert.equal(paragraphs.at(-1), "Body page two.");
    if (reference.name.startsWith("reassign")) {
      assert.equal(paragraphs[2], "Field 3:  End.");
      assert.ok(paragraphs[1]!.includes("Old customer"));
      assert.ok(paragraphs[3]!.includes("Old customer two"));
    }
  } finally {await fs.destroy();}
});

for (const form of ["simple", "complex"]) it(`omits hidden SET caches from body PDF and TXT (${form})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-set-field/hidden-body-${form}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(txt.exitCode, 0, txt.stderr);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeffField 1:  End.\nBody page two.\n"));
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), ["Field 1: End.", "Body page two."]);
  assert.deepEqual(files.get("/source.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean, separate = true) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r>${separate ? '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache : ""}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(body: string) {
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return inspect(files.get("/source.odt")!);
}
for (const complex of [false, true]) it(`preserves empty, adjacent and escaped SET values and surrounding styles (${complex})`, async () => {
  const value = '  R&D <Ada> "Lovelace"\t🚀\nNext\r  ';
  const instruction = ` SET Customer "${value.replaceAll('"', '\\"')}" \\* MERGEFORMAT `;
  const {nodes, fields, declarations, paragraphs} = await convert(run("Before ", '<w:b/><w:color w:val="FF0000"/>') + field(instruction, run("old".repeat(6000), "<w:i/>") + field("REF Customer", run("nested cache"), false) + run("cache"), complex) + field('SET Customer ""', "", complex) + run(" After", '<w:i/><w:color w:val="0000FF"/>') + field('SET Other "Last"', "", complex, false));
  assert.equal(paragraphs[0], "Before  After");
  assert.deepEqual(fields.map(node => attr(node, "office:string-value")), [value, "", "Last"]);
  assert.deepEqual(fields.map(node => attr(node, "text:formula")), [`ooow:${value}`, "ooow:", "ooow:Last"]);
  assert.deepEqual(declarations.map(node => attr(node, "text:name")), ["Customer", "Other"]);
  assert.ok(fields.every(node => attr(node, "text:display") === "none" && text(node) === ""));
  for (const [content, property, expected] of [["Before ", "fo:font-weight", "bold"], ["Before ", "fo:color", "#ff0000"], [" After", "fo:font-style", "italic"], [" After", "fo:color", "#0000ff"]]) {
    const span = nodes.find(node => node.name === "text:span" && text(node) === content)!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, property!), expected);
  }
});

for (const complex of [false, true]) it(`retains a paragraph containing only an empty SET (${complex})`, async () => {
  const {fields, declarations, paragraphs} = await convert(field('SET Customer ""', "", complex));
  assert.equal(fields.length, 1);
  assert.equal(declarations.length, 1);
  assert.equal(attr(fields[0]!, "office:string-value"), "");
  assert.deepEqual(paragraphs, [""]);
});

it("keeps malformed, unsupported and oversized SET instructions opaque", async () => {
  const instructions = ['SET', 'SET Customer', 'SET Customer "Unclosed', 'SET Customer "Ada" extra', 'SET Customer "Ada" \\x', 'SET Customer "Ada"'.padEnd(257)];
  const {fields, declarations, paragraphs} = await convert(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.equal(fields.length, 0);
  assert.equal(declarations.length, 0);
  assert.equal(paragraphs[0], "Cache".repeat(instructions.length * 2));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps hidden assignment export atomic and bounded (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field('SET Customer "Ada Lovelace"', run("Old assignment"), true));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:variable-set")) {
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
