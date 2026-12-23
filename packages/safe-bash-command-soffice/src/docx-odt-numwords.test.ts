import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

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
  return {entries, nodes, fields: nodes.filter(node => node.name === "text:word-count")};
}
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numwords/${name}.docx`, import.meta.url)));

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Both encodings emit <text:word-count>5</text:word-count> and store Words=5.
// Changing only the ODT's stored Words to 17 gives 17 on independent reread.
for (const [name, sha256] of [
  ["numwords-simple", "40261a8743748266c4494bfd2db8864636e7a8adcf75f384ca417bd2212066c6"],
  ["numwords-complex", "2861f228f97c11f2c9af6eed8c4f19d24d54c0d039ba3bdbde36f7ec69f00fae"],
  ["numwords-qualified-metadata", "592b38428349dc0507445814cb8bfd8dd09b301098432f65bdac16513dd05edd"]
]) it(`exports live NUMWORDS with recorded display and statistics (${name})`, async () => {
  const input = fixture(name!);
  assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const {entries, nodes, fields} = inspect(await readFuseFile(fs, "/output/input.odt"));
    assert.equal(fields.length, 1);
    assert.equal(text(fields[0]!), "5");
    assert.deepEqual(fields[0]!.attributes, []);
    assert.equal(fields[0]!.children.length, 0);
    assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), ["One two three.", "Count: 5"]);
    const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-family"), "Arial");
    assert.equal(attr(properties, "fo:font-size"), "12pt");
    const meta = parseXml(decode(entries.get("meta.xml")), {retainContent: true});
    const statistic = [...elements(meta)].find(node => node.name === "meta:document-statistic")!;
    assert.equal(attr(statistic, "meta:word-count"), "5");
  } finally {await fs.destroy();}
});

it("keeps the SDK export live across stored-statistic edits", async () => {
  const input = fixture("numwords-complex"), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {entries, fields} = inspect(files.get("/input.odt")!);
  assert.equal(text(fields[0]!), "5");
  const content = entries.get("content.xml")!.slice();
  const meta = parseXml(decode(entries.get("meta.xml")), {retainContent: true});
  const statistic = [...elements(meta)].find(node => node.name === "meta:document-statistic")!;
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  const serialize = (node: XmlElement): string => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(node === statistic && a.name === "meta:word-count" ? "17" : a.value)}"`).join("")}>${node.content.map(part => part.kind === "element" ? serialize(part) : escape(part.text)).join("")}</${node.name}>`;
  entries.set("meta.xml", encode(serialize(meta)));
  assert.deepEqual(entries.get("content.xml"), content);
  files.set("/edited.odt", createStoredZipArchive(Object.fromEntries(entries)));
  const reread = await runSofficeCli(["--convert-to", "docx", "/edited.odt"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.docx")!).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.name === "w:instrText").map(node => node.text.trim()), ["NUMWORDS"]);
  assert.equal(nodes.filter(node => node.name === "w:t").map(node => node.text).join(""), "One two three.Count: 17");
  assert.deepEqual(files.get("/input.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 3))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(3))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return inspect(files.get("/input.odt")!);
}
for (const complex of [false, true]) it(`keeps adjacent identities and counts a field once regardless of its cache (${complex})`, async () => {
  const {nodes, fields} = await convert(`<w:p>${run("Before ")}${field(" numwords ", run("stale cached ") + run("words"), complex)}${run(" ")}${field("NUMWORDS", run(""), complex)}${run(" After")}</w:p>`);
  assert.equal(fields.length, 2);
  assert.deepEqual(fields.map(text), ["4", "4"]);
  assert.equal(text(nodes.find(node => node.name === "text:p")!), "Before 4 4 After");
});
it("counts across chunk, run, paragraph and table-cell boundaries", async () => {
  const word = "a".repeat(16383) + "é";
  const {fields} = await convert(`<w:p>${run(word.slice(0, 10))}${run(word.slice(10))}</w:p><w:tbl><w:tr><w:tc><w:p>${run("two three")}</w:p></w:tc></w:tr></w:tbl><w:p>${field("NUMWORDS", run("77"), false)}</w:p>`);
  assert.deepEqual(fields.map(text), ["4"]);
});
it("leaves unknown, oversized and unsupported statistic instructions opaque", async () => {
  const instructions = ["NUMCHARS EXTRA", "NUMWORDS EXTRA", "NUMWORDS \\* ROMAN", "NUMWORDS".padEnd(257), "UNKNOWN"];
  const {nodes, fields} = await convert(`<w:p>${instructions.flatMap(instruction => [false, true].map(complex => field(instruction, run("77"), complex))).join("")}</w:p>`);
  assert.equal(fields.length, 0);
  assert.equal(text(nodes.find(node => node.name === "text:p")!), "77".repeat(10));
});
it("bounds shared recognition and resets independent complex-field identities", async () => {
  const {DocxBodyFields, docxBodyField} = await import("./docx-body-fields.js");
  assert.equal(docxBodyField(" numwords ".padEnd(256)), "NUMWORDS");
  const fields = new DocxBodyFields();
  for (const id of [17, 21]) {
    fields.marker("begin", id);
    fields.addInstruction("NUM"); fields.addInstruction("WORDS");
    assert.equal(fields.marker("separate"), false);
    assert.deepEqual(fields.document, {name: "word-count", id, fixed: false});
    assert.equal(fields.suppress, false);
    fields.marker("end");
    assert.equal(fields.document, undefined);
  }
  fields.marker("begin"); fields.addInstruction("NUMWORDS" + " ".repeat(10000)); fields.marker("separate");
  assert.equal(fields.document, undefined);
  assert.equal(fields.suppress, false);
});
it("preserves cached results on unrelated DOCX output routes", async () => {
  for (const name of ["numwords-simple", "numwords-complex"]) {
    const input = fixture(name), files = new Map([["/input.docx", input]]);
    for (const format of ["txt", "rtf", "pdf"]) {
      const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = files.get(`/input.${format}`)!;
      assert.ok((format === "pdf" ? PdfDocument.load(output).getPage(0).extractText() : decode(output)).includes("77"));
    }
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NUMWORDS export atomic and releases storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("numwords-complex"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:word-count>")) {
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
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await backing.destroy();}
});
