import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-styleref/expected.json" with {type: "json"};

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
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true})), ...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  return {nodes, fields: nodes.filter(node => node.name === "loext:style-ref")};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return inspect(files.get("/source.odt")!);
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
for (const reference of references) it(`retains live named-style references: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-styleref/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const {nodes, fields} = await convert(input);
  assert.deepEqual(fields.map(text), reference.results);
  for (const field of fields) {
    assert.equal(attr(field, "text:reference-format"), "text");
    assert.equal(attr(field, "text:ref-name"), reference.style);
    assert.equal(field.children.length, 0);
  }
  assert.equal(nodes.filter(node => node.name === "text:chapter").length, 0);
  if (!reference.name.includes("missing")) {
    const named = nodes.find(node => node.name === "style:style" && attr(node, "style:display-name") === reference.style)!;
    assert.ok(named, "the referenced paragraph style is exported");
    const heading = nodes.find(node => (node.name === "text:p" || node.name === "text:h") && text(node) === "Overview")!;
    const automatic = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(heading, "text:style-name"))!;
    assert.equal(attr(automatic, "style:parent-style-name"), attr(named, "style:name"));
  }
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(body: string, name = "Section Title") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Target"><w:name w:val="${escape(name)}"/></w:style></w:styles>`)
  });
}
for (const complex of [false, true]) it(`searches forward and keeps field formatting and adjacent fields (${complex})`, async () => {
  const name = "R&D <Title>", instruction = `STYLEREF "${name}"`;
  const {nodes, fields} = await convert(source(`<w:p>${run("Before ")}${field(instruction, run("Old", "<w:b/>") + run(" chapter", "<w:i/>"), complex)}${field(instruction, "", complex)}${field("TITLE", run("Document title"), complex)}${run(" After")}</w:p><w:p><w:pPr><w:pStyle w:val="Target"/></w:pPr>${run("Revised & edited")}</w:p>`, name));
  assert.deepEqual(fields.map(text), ["Revised & edited", "Revised & edited"]);
  assert.ok(fields.every(node => attr(node, "text:ref-name") === name));
  assert.equal(nodes.filter(node => node.name === "text:title").length, 1);
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:font-weight"), "normal");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
});

for (const route of ["command", "file"] as const) it(`exports STYLEREF through the ${route} route`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-styleref/body-simple-two-headings.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  let diagnostic = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/source.odt");
    assert.deepEqual(inspect(output).fields.map(text), ["Overview", "Details"]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

it("bounds instruction parsing and resets retained style identity", async () => {
  const {DocxBodyFields, docxStyleReferenceInstruction} = await import("./docx-body-fields.js");
  assert.equal(docxStyleReferenceInstruction(' styleref "Section Title" \\* mergeformat '.padEnd(256)), "Section Title");
  assert.equal(docxStyleReferenceInstruction('STYLEREF Target'), "Target");
  const fields = new DocxBodyFields();
  fields.marker("begin", 17);
  fields.addInstruction('STYLEREF "Section ');
  fields.addInstruction('Title"');
  fields.marker("separate");
  assert.deepEqual(fields.document, {name: "style-ref", style: "Section Title", id: 17, fixed: false});
  assert.equal(fields.suppress, false);
  fields.marker("end");
  assert.equal(fields.document, undefined);
  for (const nested of [false, true]) {
    fields.marker("begin"); fields.addInstruction('STYLEREF Target');
    if (nested) {fields.marker("begin"); fields.addInstruction("PAGE"); fields.marker("end");}
    else fields.addInstruction(" ".repeat(10000));
    fields.marker("separate");
    assert.equal(fields.document, undefined);
    assert.equal(fields.suppress, false);
    fields.marker("end");
  }
});

it("keeps malformed and unsupported style references opaque", async () => {
  const instructions = ['STYLEREF', 'STYLEREF ""', 'STYLEREF "Unclosed', 'STYLEREF "Name"extra', 'STYLEREF Name extra', 'STYLEREF Name \\n', 'STYLEREF 1', 'STYLEREF "1"', 'STYLEREF Name'.padEnd(257)];
  const {nodes, fields} = await convert(source('<w:p>' + instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join("") + '</w:p>'));
  assert.equal(fields.length, 0);
  assert.equal(text(nodes.find(node => node.name === "office:text")!), "Cache".repeat(instructions.length * 2));
});

it("streams long referenced text and split caches within storage bounds", async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const title = "a".repeat(16383) + "🚀 & <edited>";
  const {fields} = await convert(source('<w:p><w:pPr><w:pStyle w:val="Target"/></w:pPr>' + run(title) + '</w:p><w:p>' + field('STYLEREF "Section Title"', run("b".repeat(16383), "<w:b/>") + run("🚀 old", "<w:i/>"), true) + '</w:p>'));
  assert.deepEqual(fields.map(text), [title]);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps style reference export atomic and releases scratch storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-styleref/body-complex-two-headings.docx", import.meta.url)));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<loext:style-ref")) {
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
