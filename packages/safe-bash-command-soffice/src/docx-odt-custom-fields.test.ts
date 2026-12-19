import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-custom-fields/expected.json" with {type: "json"};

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
  return {entries, nodes, fields: nodes.filter(node => node.name === "text:user-defined"), body: text(nodes.find(node => node.name === "office:text")!)};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Matching strings are live; stale strings and typed caches are fixed. Date
// fields retain the captured numeric style, not a newly inferred date format.
for (const reference of references) it(`retains recorded body DOCPROPERTY identity and cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-custom-fields/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {entries, nodes, fields, body} = inspect(files.get("/source.odt")!);
  assert.equal(fields.length, 1);
  assert.deepEqual(Object.fromEntries(fields[0]!.attributes.map(attribute => [attribute.name, attribute.value])), reference.attributes);
  assert.equal(text(fields[0]!), reference.cache);
  assert.equal(fields[0]!.children.length, 0, "Writer imports cached presentation as direct character data");
  const style = nodes.find(node => attr(node, "style:name") === reference.attributes["style:data-style-name"])!;
  assert.equal(style.name, reference.attributes["style:data-style-name"] === "N99" ? "number:boolean-style" : "number:number-style");
  assert.deepEqual(style.children.map(node => ({name: node.name, attributes: node.attributes.map(({name, value}) => ({name, value}))})), reference.attributes["style:data-style-name"] === "N99"
    ? [{name: "number:boolean", attributes: []}]
    : [{name: "number:number", attributes: [{name: "number:min-integer-digits", value: "1"}]}]);
  assert.ok(body.includes(reference.pages[0]!), body);
  assert.equal(nodes.filter(node => node.name === "text:title").length, 0);
  const meta = parseXml(decode(entries.get("meta.xml")), {retainContent: true}).children[0]!;
  assert.ok(meta.children.some(node => node.name === "meta:user-defined" && attr(node, "meta:name") === reference.attributes["text:name"]));
  if (reference.name.startsWith("shadow")) assert.equal(text(meta.children.find(node => node.name === "dc:title")!), "Built-in title");
  for (const format of ["txt", "pdf"]) {
    const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    if (format === "txt") assert.deepEqual(files.get("/source.txt"), encode(reference.txt));
    else {
      const pdf = PdfDocument.load(files.get("/source.pdf")!);
      assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), reference.pages);
    }
  }
  assert.deepEqual(files.get("/source.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean, locked = false) {
  const lock = locked ? ' w:fldLock="true"' : "";
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"${lock}/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 14))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(14))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}"${lock}>${cache}</w:fldSimple>`;
}
function document(body: string, properties: {name: string; value: string}[]) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`),
    "docProps/core.xml": encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Built-in title</dc:title></cp:coreProperties>'),
    "docProps/custom.xml": encode(`<c:Properties xmlns:c="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${properties.map(({name, value}) => `<c:property name="${escape(name)}"><v:lpwstr>${escape(value)}</v:lpwstr></c:property>`).join("")}</c:Properties>`)
  });
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return inspect(files.get("/source.odt")!);
}

for (const complex of [false, true]) it(`keeps split custom caches live only for exact string matches (${complex})`, async () => {
  const name = 'R&D <名> "draft"\t\n\r🚀', instruction = `docproperty "${name.replaceAll('"', '\\"')}" \\* mergeformat`;
  const value = "a".repeat(16383) + "🚀 & <old>\r\n\t".repeat(40);
  const split = run(value.slice(0, 90), "<w:b/>") + run(value.slice(90), "<w:i/>");
  const input = document(run("Before ") + field(instruction, split, complex)
    + field(instruction, run(value.slice(0, -1)), complex)
    + field(instruction, run(value + "extra"), complex)
    + field(instruction, run("b" + value.slice(1)), complex)
    + field(instruction, run(value), complex, true)
    + field('DOCPROPERTY "Title"', run("Custom title"), complex)
    + field('DOCPROPERTY "title"', run("Built-in title"), complex)
    + field("TITLE", run("Built-in title"), complex) + run(" After"), [{name, value}, {name: "Title", value: "Custom title"}]);
  const {nodes, fields, body} = await convert(input);
  assert.equal(fields.length, 6);
  assert.deepEqual(fields.map(node => attr(node, "text:fixed")), [undefined, "true", "true", "true", "true", undefined]);
  assert.deepEqual(fields.slice(0, 5).map(node => attr(node, "text:name")), Array(5).fill(name));
  assert.deepEqual(fields.map(text), [value, value.slice(0, -1), value + "extra", "b" + value.slice(1), value, "Custom title"]);
  assert.ok(fields.every(node => node.children.length === 0));
  assert.equal(nodes.filter(node => node.name === "text:title").length, 2);
  assert.equal(nodes.filter(node => node.name === "number:number-style").length, 1);
  assert.equal(body, `Before ${value}${value.slice(0, -1)}${value}extrab${value.slice(1)}${value}Custom titleBuilt-in titleBuilt-in title After`);
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const formatting = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(formatting, "fo:font-weight"), "normal");
  assert.equal(attr(formatting, "fo:font-style"), complex ? "normal" : "italic");
});

it("leaves missing, unsupported, malformed and oversized custom instructions as cached text", async () => {
  const instructions = ['DOCPROPERTY', 'DOCPROPERTY ""', 'DOCPROPERTY "Unclosed', 'DOCPROPERTY "Client Name"extra', 'DOCPROPERTY Missing', 'DOCPROPERTY Client Name', 'DOCPROPERTY "Client Name" \\* Upper', 'DOCPROPERTY "Client Name"'.padEnd(257)];
  const {fields, body} = await convert(document(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""), [{name: "Client Name", value: "Cache"}]));
  assert.equal(fields.length, 0);
  assert.equal(body, "Cache".repeat(instructions.length * 2));
});

for (const mode of ["command", "storage", "cancel serialization", "cancel publication", "output limit"] as const)
it(`bounds custom cache storage and preserves atomic output (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const value = "a".repeat(16383) + "🚀 & <cached>".repeat(200), saved = encode("previous ODT");
  const input = document(field('DOCPROPERTY "Client Name"', run(value.slice(0, 99)) + run(value.slice(99)), true), [{name: "Client Name", value}]);
  const scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).startsWith('<text:user-defined ')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel serialization") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const {fields} = inspect(await readFuseFile(backing, "/source.odt"));
      assert.equal(fields.length, 1); assert.equal(text(fields[0]!), value); assert.equal(attr(fields[0]!, "text:fixed"), undefined);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
