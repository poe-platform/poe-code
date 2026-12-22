import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PDFDocument, PDFDict, PDFName, PDFHexString, PDFTextField} from "pdf-lib";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-date-controls/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-date-controls/${name}.odt`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement) => [...elements(node)].filter(n => n.name === "w:t").map(n => n.text).join("");
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const controls = nodes.filter(node => node.name === "w:sdt");
  return {nodes, controls, values: controls.map(node => {
    const properties = node.children.find(n => n.name === "w:sdtPr")!;
    const date = properties.children.find(n => n.name === "w:date");
    assert.ok(date, "date must remain a typed content control");
    assert.equal(properties.children.some(n => n.name === "w:text"), false);
    return {...Object.fromEntries(["alias", "tag", "id"].map(key => [key, properties.children.find(n => n.name === `w:${key}`)?.attributes.find(a => a.name === "w:val")?.value])),
      fullDate: attr(date, "w:fullDate"), format: date.children.find(n => n.name === "w:dateFormat")?.attributes.find(a => a.name === "w:val")?.value,
      language: date.children.find(n => n.name === "w:lid")?.attributes.find(a => a.name === "w:val")?.value, text: text(node)};
  })};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "bytes") {
  const args = ["--headless", "--convert-to", "docx", "/input.odt"], original = input.slice();
  const files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return route === "bytes" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}
for (const sample of reference.cases) it(`retains recorded ODT date control (${sample.name})`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const {nodes, values} = inspect(await convert(input, "command"));
  assert.deepEqual(values, [sample.control]);
  assert.equal(text(nodes.find(n => n.name === "w:body")!), `Before ${sample.control.text} AfterUnchanged ordinary text.`);
});
for (const route of ["file", "bytes"] as const) it(`retains dates through the ${route} API`, async () => {
  assert.deepEqual(inspect(await convert(fixture("date-display"), route)).values, [reference.cases[1]!.control]);
});
it("rereads independently edited dates as editable PDF fields and ODT dates", async () => {
  const output = await convert(fixture("date-display")), entries = readZipArchiveEntries(output);
  const xml = decode(entries.get("word/document.xml"));
  const changed = xml.replace('2026-12-18T00:00:00Z', '2026-12-19T00:00:00Z').replace('>18/12/2026</w:t>', '>19/12/2026</w:t>');
  assert.notEqual(changed, xml);
  entries.set("word/document.xml", encode(changed));
  const edited = createStoredZipArchive(Object.fromEntries(entries));
  assert.deepEqual(inspect(edited).values, [{...reference.cases[1]!.control, fullDate: "2026-12-19T00:00:00Z", text: "19/12/2026"}]);
  for (const [path, bytes] of readZipArchiveEntries(output)) if (path !== "word/document.xml") assert.deepEqual(readZipArchiveEntries(edited).get(path), bytes);
  for (const format of ['pdf:writer_pdf_Export:{"ExportFormFields":{"type":"boolean","value":"true"}}', "pdf", "odt"]) {
    const files = new Map([["/edited.docx", edited]]), result = await runSofficeCli(["--convert-to", format, "/edited.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/edited.docx"), edited);
    if (format === "odt") {
      const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.odt")!).get("content.xml"))))];
      const control = nodes.find(n => n.name === "loext:content-control")!;
      assert.ok(control);
      assert.deepEqual(["date", "alias", "tag", "id", "current-date", "date-format", "date-rfc-language-tag"].map(key => attr(control, `loext:${key}`)), ["true", "Recipient date", "recipient-tag", "12345", "2026-12-19T00:00:00Z", "dd/MM/yyyy", "en-US"]);
      assert.equal([...elements(control)].map(node => node.text).join(""), "19/12/2026");
      continue;
    }
    const pdf = await PDFDocument.load(files.get("/edited.pdf")!), fields = pdf.getForm().getFields();
    if (format === "pdf") {assert.equal(fields.length, 0); continue;}
    assert.equal(fields.length, 1);
    const field = fields[0]!;
    assert.ok(field instanceof PDFTextField);
    assert.equal(field.getText(), "19/12/2026");
    assert.equal(field.isReadOnly(), false);
    assert.equal(field.acroField.getFlags(), 0);
    assert.equal(field.acroField.dict.lookup(PDFName.of("TU"), PDFHexString).decodeText(), "Recipient date");
    const actions = field.acroField.dict.lookup(PDFName.of("AA"), PDFDict);
    for (const [key, action] of [["F", "AFDate_FormatEx"], ["K", "AFDate_KeystrokeEx"]])
      assert.equal(actions.lookup(PDFName.of(key!), PDFDict).lookup(PDFName.of("JS"), PDFHexString).decodeText(), `${action}("dd/mm/yyyy");`);
    field.setText("20/12/2026");
    assert.equal(((await PDFDocument.load(await pdf.save())).getForm().getFields()[0] as PDFTextField).getText(), "20/12/2026");
  }
});

it("streams long date metadata and preserves adjacent independent controls", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const format = 'dd/MM/yyyy "🚀 & <"'.repeat(600), entries = readZipArchiveEntries(fixture("date-display"));
  const xml = decode(entries.get("content.xml"));
  const escaped = format.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  entries.set("content.xml", encode(xml.replace('loext:date-format="dd/MM/yyyy"', `loext:date-format="${escaped}"`).replace('</loext:content-control>', '</loext:content-control><loext:content-control loext:date="true" loext:id="12346" loext:current-date="2027-01-01T00:00:00Z">2027-01-01</loext:content-control>')));
  const {values} = inspect(await convert(createStoredZipArchive(Object.fromEntries(entries))));
  assert.deepEqual(values, [{...reference.cases[1]!.control, format}, {id: "12346", alias: undefined, tag: undefined, fullDate: "2027-01-01T00:00:00Z", format: undefined, language: undefined, text: "2027-01-01"}]);
});
for (const mode of ["storage failure", "cancel date", "cancel publication", "output limit"] as const)
it(`preserves source, prior output and scratch cleanup on ${mode}`, async t => {
  const input = fixture("date"), saved = encode("previous DOCX");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w:date")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel date") controller.abort(failure);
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
    const pending = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: backing, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
