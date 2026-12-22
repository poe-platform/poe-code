import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDocument, PDFDropdown, PDFName, PDFString, PDFHexString} from "pdf-lib";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-combo/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;").replaceAll("\t", "&#9;");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-combo/${id}.odt`, import.meta.url)));
const nodes = (bytes: Uint8Array) => [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml"))))];
const text = (nodes: XmlElement[]) => nodes.filter(n => n.localName === "t").map(n => n.text).join("");
function controls(nodes: XmlElement[]) {
  return nodes.filter(node => node.localName === "sdt").map(control => {
    const properties = control.children.find(node => node.localName === "sdtPr")!;
    const list = properties.children.find(node => node.localName === "comboBox");
    assert.ok(list, "ODT combo must remain an editable DOCX combo");
    assert.equal(properties.children.some(node => node.localName === "dropDownList"), false);
    return {
      ...Object.fromEntries(properties.children.filter(node => ["alias", "tag", "id"].includes(node.localName)).map(node => [node.localName, attr(node, "val")])),
      type: list.localName,
      choices: list.children.map(item => ({displayText: attr(item, "displayText"), value: attr(item, "value")})),
      text: text([...elements(control.children.find(node => node.localName === "sdtContent")!)])
    };
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command") {
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>(), original = input.slice();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  const args = ["--headless", "--convert-to", "docx", "/input.odt"], files = new Map([["/input.odt", input]]);
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.equal(scratch.size, 0);
    if (route !== "bytes") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return route === "bytes" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}

// Recorded WASM expectations include both ODT flags, distinct stored values,
// custom and listed current text, and the ordinary-text negative.
for (const sample of reference.cases) it(`retains recorded ODT combo ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const output = nodes(await convert(input));
  assert.deepEqual(controls(output), sample.controls);
  assert.equal(text(output), sample.text);
});
for (const route of ["file", "bytes"] as const) it(`retains ODT combo through ${route}`, async () => {
  assert.deepEqual(controls(nodes(await convert(fixture("combo"), route))), reference.cases[0]!.controls);
});

for (const flags of ['loext:combobox="1"', 'loext:dropdown="true" loext:combobox="true"'] as const)
it(`recognizes combo semantics with ${flags}`, async () => {
  const entries = readZipArchiveEntries(fixture("combo"));
  entries.set("content.xml", encode(decode(entries.get("content.xml")).replace('loext:combobox="true" loext:dropdown="true"', flags)));
  assert.deepEqual(controls(nodes(await convert(createStoredZipArchive(Object.fromEntries(entries))))), reference.cases[0]!.controls);
});

it("rereads an independently edited DOCX combo as an editable PDF choice", async () => {
  const original = readZipArchiveEntries(await convert(fixture("combo")));
  const document = decode(original.get("word/document.xml"));
  assert.deepEqual(controls(nodes(createStoredZipArchive(Object.fromEntries(original)))), reference.cases[0]!.controls);
  const edited = new Map(original);
  edited.set("word/document.xml", encode(document.replace(">Robin</w:t>", ">New name</w:t>")));
  assert.notDeepEqual(edited.get("word/document.xml"), original.get("word/document.xml"));
  const input = createStoredZipArchive(Object.fromEntries(edited));
  for (const [name, bytes] of readZipArchiveEntries(input)) if (name !== "word/document.xml") assert.deepEqual(bytes, original.get(name));
  assert.deepEqual(controls(nodes(input)), [{...reference.cases[0]!.controls[0], text: "New name"}]);
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"true"}}', "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = await PDFDocument.load(files.get("/input.pdf")!), fields = pdf.getForm().getFields(), expected = reference.editedWidget;
  assert.equal(fields.length, 1);
  const field = fields[0]!;
  assert.ok(field instanceof PDFDropdown);
  assert.equal(field.getName(), expected.name);
  assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), expected.label);
  assert.equal(field.acroField.getFlags(), expected.flags);
  assert.equal(field.isEditable(), true);
  assert.deepEqual(field.getOptions(), expected.choices);
  assert.deepEqual(field.getSelected(), [expected.value]);
  const reopened = await PDFDocument.load(await pdf.save());
  assert.deepEqual(reopened.getForm().getDropdown(expected.name).getSelected(), [expected.value]);
  assert.deepEqual(reopened.getForm().getDropdown(expected.name).getOptions(), expected.choices);
});

it("streams escaped choices and preserves styled custom text and adjacent empty combos", async t => {
  const label = "a".repeat(2047) + '🚀 R&D <draft> "quoted"\n\t'.repeat(100), value = "stored\rvalue";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const attributes = `loext:combobox="true" loext:dropdown="true" loext:alias="${escape(label)}" loext:tag="recipient"`;
  const choice = `<loext:list-item loext:display-text="${escape(label)}" loext:value="${escape(value)}"/>`;
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><office:automatic-styles><style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><text:p>Before <loext:content-control ${attributes} loext:id="1">${choice}${choice}<loext:list-item loext:display-text="" loext:value="empty"/>Mor<text:span text:style-name="B">gan</text:span></loext:content-control><loext:content-control ${attributes} loext:id="2"/><loext:content-control ${attributes} loext:id="3"></loext:content-control> After</text:p></office:text></office:body></office:document-content>`)});
  const output = nodes(await convert(input)), metadata = {alias: label, tag: "recipient", type: "comboBox"};
  assert.deepEqual(controls(output), [
    {...metadata, id: "1", choices: [{displayText: label, value}, {displayText: label, value}, {displayText: "", value: "empty"}], text: "Morgan"},
    {...metadata, id: "2", choices: [], text: ""}, {...metadata, id: "3", choices: [], text: ""}
  ]);
  assert.equal(text(output), "Before Morgan After");
  const bold = output.find(node => node.localName === "r" && text([...elements(node)]) === "gan");
  assert.ok(bold && [...elements(bold)].some(node => node.localName === "b"));
});

for (const mode of ["storage failure", "cancel combo", "cancel publication", "budget"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("combo"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w:comboBox")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel combo") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", saved);
    const pending = runSofficeFileCli(["--headless", "--convert-to", "docx", "/input.odt"], {filesystem: backing,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else if (mode === "budget") await assert.rejects(pending, /limit/i);
    else await assert.rejects(pending, error => error === failure);
    if (mode !== "budget") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
