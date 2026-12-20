import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-ask-field/expected.json" with {type: "json"};
import quotedReferences from "./fixtures/docx-odt-ask-field/quoted-names.json" with {type: "json"};
import {docxAskInstruction} from "./docx-body-fields.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return {root, nodes, inputs: nodes.filter(node => node.name === "text:variable-input"), paragraphs: nodes.filter(node => node.name === "text:p").map(text)};
}

// Recorded actual LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// DomainMapper_Impl::handleFieldAsk creates a hidden string SetExpression with
// IsInput and the quoted Hint. txtflde FIELD_ID_VARIABLE_INPUT exports the current
// answer, not the authored default. Actual DOCX rereads restore ASK and REF;
// answer-only ODT edits change the reread value without changing the REF cache.
// Quoted name tokens remain literal, distinct from REF Customer. WASM-saved
// roundtrips have empty ASK answers; simple/complex source exports are identical.
// Only optional empty formula/string-value metadata is normalized below.
for (const reference of [...references, ...quotedReferences]) it(`retains named ASK input metadata: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-ask-field/${reference.name}.docx`, import.meta.url)));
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
    const {root, nodes, inputs, paragraphs} = inspect(await readFuseFile(fs, "/source.odt"));
    for (const [kind, expected] of Object.entries(reference.fields)) {
      const actual = nodes.filter(node => node.name === `text:${kind}`).map(node => ({attributes: attributes(node), cache: text(node)}));
      if (kind === "variable-input") for (const field of actual) {
        if (field.attributes["text:formula"] === "ooow:") delete field.attributes["text:formula"];
        if (field.attributes["office:string-value"] === "") delete field.attributes["office:string-value"];
      }
      assert.deepEqual(actual, expected);
    }
    assert.equal(inputs[0]!.children.length, 0);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.deepEqual(paragraphs, reference.paragraphs);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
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

for (const complex of [false, true]) it(`shares named variables, preserves spelling and closure style, and distinguishes FILLIN (${complex})`, async () => {
  const {root, nodes, inputs, paragraphs} = await convert(run("Before ")
    + field('ASK Customer "Customer name" \\d "Ada Lovelace"', run("Grace ", "<w:i/>") + run("Hopper", '<w:b/><w:color w:val="123456"/>'), complex)
    + field('REF CUSTOMER', run("Old customer"), complex)
    + field('FILLIN "Unnamed"', run("Visible answer"), complex)
    + field('SET Customer "Updated"', run("Stale SET"), complex)
    + field('REF Customer', run("Another cache"), complex)
    + field('REF Unknown', run("Unbound"), complex)
    + field('SEQ Figure \\* roman', run("iv"), complex) + run(" After"));
  assert.equal(inputs.length, 1);
  assert.equal(attr(inputs[0]!, "office:string-value"), "Grace Hopper");
  assert.equal(attr(inputs[0]!, "text:description"), '"Customer name" ');
  assert.equal(nodes.filter(node => node.name === "text:variable-decl").length, 1);
  assert.deepEqual(nodes.filter(node => node.name === "text:variable-get").map(node => ({attributes: attributes(node), cache: text(node)})), [
    {attributes: {"text:name": "CUSTOMER"}, cache: "Old customer"}, {attributes: {"text:name": "Customer"}, cache: "Another cache"}
  ]);
  assert.deepEqual(nodes.filter(node => node.name === "text:text-input").map(node => ({attributes: attributes(node), cache: text(node)})), [{attributes: {"text:description": "Unnamed"}, cache: "Visible answer"}]);
  assert.equal(paragraphs[0], "Before Old customerVisible answerAnother cacheUnboundiv After");
  const parent = [...elements(root)].find(node => node.children.includes(inputs[0]!))!;
  assert.equal(parent.name, "text:span");
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(parent, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:font-weight"), "bold");
  assert.equal(attr(properties, "fo:color"), "#123456");
});

for (const complex of [false, true]) for (const answer of ["", 'Zoë & <name> "quoted"\tline\n' + "🙂é".repeat(4000)])
it(`streams an ASK answer and retains an empty input anchor (${complex}, ${answer.length})`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const {inputs, paragraphs} = await convert(field('ASK "Customer" "Customer name"', run(answer.slice(0, 5000)) + run(answer.slice(5000)), complex));
  assert.equal(inputs.length, 1);
  assert.equal(attr(inputs[0]!, "text:name"), '"Customer"');
  assert.equal(attr(inputs[0]!, "office:string-value"), answer);
  assert.equal(attr(inputs[0]!, "text:formula"), `ooow:${answer}`);
  assert.equal(text(inputs[0]!), "");
  assert.deepEqual(paragraphs, [""]);
});

it("keeps oversized or unsupported ASK instructions opaque", async () => {
  const instructions = ['ASK', 'ASK "" "Prompt"', 'ASK "Customer Name" "Prompt"', 'ASK "Customer "Prompt"', 'ASK Cus"tomer "Prompt"', 'ASK "Cus"tomer" "Prompt"', 'ASK Customer "' + "x".repeat(257) + '"'];
  const {inputs, paragraphs} = await convert(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.equal(inputs.length, 0);
  assert.deepEqual(paragraphs, ["Cache".repeat(instructions.length * 2)]);
});

it("bounds quoted ASK names without removing their quotes", () => {
  assert.deepEqual(docxAskInstruction('ASK "Customer"'.padEnd(256)), {variable: '"Customer"', description: '"Customer"'});
  for (const instruction of ['ASK "Customer"'.padEnd(257), 'ASK "Customer\0" "Prompt"'])
    assert.equal(docxAskInstruction(instruction), undefined);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps ASK output atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field('ASK "Customer" "Customer name"', run("Grace Hopper"), true) + field("REF Customer", run("Old customer"), true));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    await this.prepare();
    if (decode(bytes).includes("<text:variable-input")) {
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

for (const complex of [false, true]) it(`retains adjacent input occurrences and their answers separately (${complex})`, async () => {
  const {inputs, nodes, paragraphs} = await convert(field('ASK Customer "First prompt"', run("Grace Hopper"), complex)
    + field('REF Customer', run("First cache"), complex)
    + field('ASK Customer "Second prompt"', run("Katherine Johnson"), complex)
    + field('REF Customer', run("Second cache"), complex));
  assert.deepEqual(inputs.map(node => [attr(node, "text:name"), attr(node, "text:description"), attr(node, "office:string-value"), text(node)]), [
    ["Customer", '"First prompt"', "Grace Hopper", ""], ["Customer", '"Second prompt"', "Katherine Johnson", ""]
  ]);
  assert.equal(nodes.filter(node => node.name === "text:variable-decl").length, 1);
  assert.deepEqual(paragraphs, ["First cacheSecond cache"]);
});
