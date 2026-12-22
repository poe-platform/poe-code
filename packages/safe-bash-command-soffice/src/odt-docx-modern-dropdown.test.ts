import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-modern-dropdown/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-modern-dropdown/${name}.odt`, import.meta.url)));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  return {
    controls: nodes.filter(node => node.localName === "sdt" && node.children.some(child =>
      child.localName === "sdtPr" && child.children.some(property => property.localName === "dropDownList"))).map(node => {
      const properties = node.children.find(child => child.localName === "sdtPr")!;
      const list = properties.children.find(child => child.localName === "dropDownList");
      assert.ok(list, "modern dropdown must remain a selection-only content control");
      assert.equal(properties.children.some(child => ["lock", "temporary", "comboBox"].includes(child.localName)), false);
      return {
        attributes: Object.fromEntries(properties.children.filter(child => ["alias", "tag", "id"].includes(child.localName)).map(child => [child.localName, child.attributes.find(a => a.localName === "val")!.value])),
        items: list.children.map(child => Object.fromEntries(child.attributes.map(a => [a.localName, a.value]))),
        text: [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join("")
      };
    }),
    paragraphs: nodes.filter(node => node.localName === "p").map(node => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join(""))
  };
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "docx", "/input.odt"];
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
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM output; the reference converter never runs in tests.
for (const sample of reference.cases) it(`retains recorded ODT dropdown semantics in DOCX: ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  assert.deepEqual(inspect(await convert(input)), {controls: sample.controls, paragraphs: sample.paragraphs});
});
for (const route of ["file", "bytes"] as const) it(`retains dropdown identity and choices through the ${route} API`, async () => {
  const sample = reference.cases[0]!;
  assert.deepEqual(inspect(await convert(fixture(sample.name), route)), {controls: sample.controls, paragraphs: sample.paragraphs});
});

it("keeps adjacent empty dropdowns in a document without run formatting", async () => {
  const input = createStoredZipArchive({"content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><office:body><office:text><text:p><loext:content-control loext:dropdown="true" loext:id="1"/><loext:content-control loext:dropdown="true" loext:id="2"></loext:content-control></text:p></office:text></office:body></office:document-content>')});
  assert.deepEqual(inspect(await convert(input)).controls, [
    {attributes: {id: "1"}, items: [], text: ""}, {attributes: {id: "2"}, items: [], text: ""}
  ]);
});

it("streams escaped choices, keeps formatted content and separate empty controls", async t => {
  const label = "a".repeat(2047) + '🚀 R&D <draft> "quoted" '.repeat(500), value = 'stored & "value" '.repeat(1000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><text:p>Before <loext:content-control loext:dropdown="true" loext:alias="Choice &amp; name" loext:tag="tag" loext:id="12"><loext:list-item loext:display-text="${escape(label)}" loext:value="${escape(value)}"/><loext:list-item loext:display-text="" loext:value=""/>Tay<text:span text:style-name="Bold">lor</text:span></loext:content-control><loext:content-control loext:dropdown="true" loext:id="13"/><loext:content-control loext:date="true"> ordinary</loext:content-control> After</text:p></office:text></office:body></office:document-content>`)});
  const output = await convert(input), result = inspect(output);
  assert.deepEqual(result.controls, [
    {attributes: {alias: "Choice & name", tag: "tag", id: "12"}, items: [{displayText: label, value}, {displayText: "", value: ""}], text: "Taylor"},
    {attributes: {id: "13"}, items: [], text: ""}
  ]);
  assert.deepEqual(result.paragraphs, ["Before Taylor ordinary After"]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const bold = nodes.find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === "lor"))!;
  assert.ok([...elements(bold)].some(node => node.localName === "b"));
});

it("keeps an independently edited selection and the neighboring control editable on reread", async () => {
  const input = fixture("dropdown"), entries = readZipArchiveEntries(input);
  const root = parseXml(decode(entries.get("content.xml")), {retainContent: true});
  const control = [...elements(root)].find(node => node.localName === "content-control")!;
  const paragraph = [...elements(root)].find(node => node.localName === "p")!;
  const second = {...control, attributes: control.attributes.map(a => a.localName === "id" ? {...a, value: "67890"} : a)};
  const serialize = (node: XmlElement, selected?: XmlElement): string => `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${node === selected ? "Taylor" : node.content.map(part => part.kind === "element" ? serialize(part, selected) : escape(part.text)).join("")}${node === paragraph ? serialize(second) : ""}</${node.name}>`;
  entries.set("content.xml", encode(serialize(root)));
  const exported = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const docx = readZipArchiveEntries(exported), document = parseXml(decode(docx.get("word/document.xml")), {retainContent: true});
  const first = [...elements(document)].find(node => node.localName === "sdt")!;
  const selected = [...elements(first)].find(node => node.localName === "t")!;
  docx.set("word/document.xml", encode(serialize(document, selected)));
  const edited = createStoredZipArchive(Object.fromEntries(docx));
  for (const [name, bytes] of readZipArchiveEntries(exported)) if (name !== "word/document.xml") assert.deepEqual(readZipArchiveEntries(edited).get(name), bytes);
  const files = new Map([["/edited.docx", edited]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/edited.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const reread = inspect(await convert(files.get("/edited.odt")!));
  const before = inspect(exported);
  assert.deepEqual(reread.controls, before.controls.map((control, i) => ({...control, text: i ? "Sam" : "Taylor"})));
  assert.deepEqual(reread.paragraphs, ["Before Taylor AfterSam", "Unchanged ordinary text."]);
});

for (const failure of ["storage", "cancel", "publication", "output limit"] as const)
it(`preserves source, destination, and scratch cleanup on dropdown ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("dropdown"), previous = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w:listItem")) {
      reached = true;
      if (failure === "storage") throw reason;
      if (failure === "cancel") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage") assert.equal((await pending).exitCode, 1);
    else await assert.rejects(pending, error => failure === "output limit" ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
    if (failure !== "output limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
