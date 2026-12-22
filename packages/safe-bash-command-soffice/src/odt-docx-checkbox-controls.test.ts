import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PDFDocument, PDFName, PDFString, PDFHexString} from "pdf-lib";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-checkbox-controls/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-checkbox-controls/${name}.odt`, import.meta.url)));
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const controls = nodes.filter(node => node.name === "w:sdt");
  return {nodes, controls, values: controls.filter(node => [...elements(node)].some(n => n.name === "w14:checkbox")).map(node => {
    const properties = [...elements(node.children.find(n => n.name === "w:sdtPr")!)];
    const property = (key: string, prefix = "w") => attr(properties.find(n => n.name === `${prefix}:${key}`), `${prefix}:val`);
    return {alias: property("alias"), tag: property("tag"), id: property("id"), checked: property("checked", "w14"),
      checkedState: property("checkedState", "w14"), uncheckedState: property("uncheckedState", "w14"),
      text: [...elements(node)].filter(n => n.name === "w:t").map(n => n.text).join("")};
  })};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "bytes") {
  const args = ["--headless", "--convert-to", "docx", "/input.odt"], original = input.slice();
  if (route === "bytes") {
    const files = new Map([["/input.odt", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return files.get("/input.docx")!;
  }
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}

// Compact editable-control expectations from recorded Writer DOCX exports.
for (const sample of reference.cases) it(`retains the recorded ODT ${sample.name} control`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const {nodes, values} = inspect(await convert(input, "command"));
  assert.deepEqual(values, [sample.control]);
  assert.equal(nodes.filter(n => n.name === "w:t").map(n => n.text).join(""), `Before ${sample.control.text} AfterUnchanged ordinary text.`);
  assert.equal(nodes.filter(n => n.name === "w:ffData" || n.name === "w:text").length, 0);
});
for (const route of ["file", "bytes"] as const) it(`retains checkbox identity through ${route}`, async () => {
  assert.deepEqual(inspect(await convert(fixture("checkbox-on"), route)).values, [reference.cases[1]!.control]);
});
it("rereads an independently checked DOCX as a checked PDF widget and ODT control", async () => {
  const output = await convert(fixture("checkbox-off")), entries = readZipArchiveEntries(output);
  const xml = decode(entries.get("word/document.xml"));
  assert.ok(xml.includes('w14:checked w14:val="0"'));
  entries.set("word/document.xml", encode(xml.replace('w14:checked w14:val="0"', 'w14:checked w14:val="1"').replace('>☐</w:t>', '>☒</w:t>')));
  const edited = createStoredZipArchive(Object.fromEntries(entries));
  assert.deepEqual(inspect(edited).values, [{...reference.cases[0]!.control, checked: "1", text: "☒"}]);
  for (const [name, bytes] of readZipArchiveEntries(output)) if (name !== "word/document.xml") assert.deepEqual(readZipArchiveEntries(edited).get(name), bytes);
  const files = new Map([["/edited.docx", edited]]);
  for (const format of ['pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"true"}}', "odt"]) {
    const result = await runSofficeCli(["--convert-to", format, "/edited.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/edited.docx"), edited);
  }
  const pdf = await PDFDocument.load(files.get("/edited.pdf")!);
  assert.equal(pdf.getForm().getFields().length, 1);
  const field = pdf.getForm().getCheckBox("Widget");
  assert.equal(field.isChecked(), true);
  assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFString, PDFHexString).decodeText(), "Recipient checkbox-off");
  const controls = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.odt")!).get("content.xml"))))].filter(n => n.name === "loext:content-control");
  assert.equal(controls.length, 1);
  for (const [name, value] of [["checkbox", "true"], ["checked", "true"], ["id", "12345"], ["checked-state", "☒"], ["unchecked-state", "☐"]]) assert.equal(attr(controls[0]!, `loext:${name}`), value);
});
it("keeps adjacent checkbox state, scoped metadata and unrelated text independent within bounded writes", async t => {
  const alias = "a".repeat(4095) + "🚀 &amp; &quot;".repeat(600);
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><office:body><office:text><text:p>Before <loext:content-control loext:checkbox="1" loext:checked="1" loext:checked-state="&#x2612;" loext:unchecked-state="&#x2610;" loext:id="-12345" loext:alias="${alias}">☒</loext:content-control><loext:content-control loext:plain-text="true" loext:id="12346">Sam</loext:content-control><loext:content-control loext:checkbox="true" loext:checked="false" loext:id="12347">☒</loext:content-control> After</text:p></office:text></office:body></office:document-content>`)});
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const {nodes, controls, values} = inspect(await convert(input));
  assert.equal(controls.length, 3);
  assert.deepEqual(values.map(value => [value.id, value.checked, value.checkedState, value.uncheckedState, value.text]), [
    ["-12345", "1", "2612", "2610", "☒"], ["12347", "0", "2612", "2610", "☒"]
  ]);
  assert.equal(values[0]!.alias, "a".repeat(4095) + '🚀 & "'.repeat(600));
  assert.equal(values[1]!.alias, undefined);
  const textControl = [...elements(controls[1]!)];
  assert.equal(attr(textControl.find(n => n.name === "w:id"), "w:val"), "12346");
  assert.ok(textControl.some(n => n.name === "w:text"));
  assert.equal(textControl.find(n => n.name === "w:t")?.text, "Sam");
  assert.equal(nodes.filter(n => n.name === "w:t").map(n => n.text).join(""), "Before ☒Sam☒ After");
});
for (const mode of ["storage failure", "cancel control", "cancel publication", "budget"] as const)
it(`preserves input, prior output and cleanup on checkbox ${mode}`, async t => {
  const input = fixture("checkbox-on"), saved = encode("previous DOCX");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w14:checkbox")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel control") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else if (mode === "budget") await assert.rejects(pending, /limit/i);
    else await assert.rejects(pending, error => error === failure);
    if (mode !== "budget") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
