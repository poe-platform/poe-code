import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-text-controls/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-text-controls/${name}.odt`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {return [...elements(node)].map(n => n.name === "w:t" ? n.text : n.name === "w:br" ? "\n" : "").join("");}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const controls = nodes.filter(node => node.name === "w:sdt");
  return {nodes, controls, values: controls.map(node => {
    const properties = node.children.find(n => n.name === "w:sdtPr")!;
    return {plain: properties.children.some(n => n.name === "w:text"),
      ...Object.fromEntries(["alias", "tag", "id"].map(key => [key, properties.children.find(n => n.name === `w:${key}`)?.attributes.find(a => a.name === "w:val")?.value])), text: text(node)};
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

// Recorded Writer exports qualify editable text controls; no live oracle in tests.
for (const sample of reference.cases) it(`retains recorded ODT text controls (${sample.name})`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const {nodes, controls, values} = inspect(await convert(input, "command"));
  assert.deepEqual(values, sample.controls);
  assert.equal(text(nodes.find(node => node.name === "w:body")!), `Before ${sample.name === "plain" ? "Alex" : sample.controls.map(control => control.text).join("")} AfterUnchanged ordinary text.`);
  if (sample.name === "text-styled") {
    const properties = [...elements(controls[0]!)];
    assert.equal(attr(properties.find(n => n.name === "w:color")!, "w:val"), "008000");
    assert.equal(attr(properties.find(n => n.name === "w:sz")!, "w:val"), "36");
    assert.equal(nodes.filter(n => n.name === "w:color" && attr(n, "w:val") === "008000").length, 1);
  }
});
for (const route of ["file", "bytes"] as const) it(`retains independent identities through ${route}`, async () => {
  assert.deepEqual(inspect(await convert(fixture("text-pair"), route)).values, reference.cases.find(c => c.name === "text-pair")!.controls);
});
for (const name of ["text-pair", "rich"]) it(`retains an independent edit when rereading ${name}`, async () => {
  const output = await convert(fixture(name)), entries = readZipArchiveEntries(output);
  const xml = decode(entries.get("word/document.xml"));
  const changed = xml.replace('>Alex</w:t>', '>Ada</w:t>');
  assert.notEqual(changed, xml);
  entries.set("word/document.xml", encode(changed));
  const edited = createStoredZipArchive(Object.fromEntries(entries));
  const before = inspect(output), after = inspect(edited);
  assert.deepEqual(after.values, before.values.map((value, index) => index ? value : {...value, text: "Ada"}));
  if (name === "text-pair") assert.deepEqual(after.controls[1], before.controls[1]);
  for (const [path, bytes] of readZipArchiveEntries(output)) if (path !== "word/document.xml") assert.deepEqual(readZipArchiveEntries(edited).get(path), bytes);
  const files = new Map([["/edited.docx", edited]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/edited.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const controls = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.odt")!).get("content.xml"))))].filter(n => n.name === "loext:content-control");
  assert.deepEqual(controls.map(n => [attr(n, "loext:id"), [...elements(n)].map(part => part.text).join("")]), name === "rich" ? [["12345", "Ada"]] : [["12345", "Ada"], ["12346", "Sam"]]);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const control = (body: string, properties = 'loext:plain-text="true"') => `<loext:content-control ${properties}>${body}</loext:content-control>`;
const document = (body: string) => createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`)});
it("streams escaped metadata and content, preserving empty and adjacent controls", async t => {
  const label = "a".repeat(4095) + '🚀 & < "'.repeat(600), value = "a".repeat(16383) + "🚀";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const {controls, values, nodes} = inspect(await convert(document(control("") + control(value + "<text:line-break/>Lin", `loext:alias="${escape(label)}" loext:tag="${escape(label)}" loext:id="-12345"`) + '<loext:content-control/>' + control("Sam") + " After")));
  assert.deepEqual(controls.map(text), ["", value + "\nLin", "", "Sam"]);
  assert.deepEqual(values[1], {plain: false, alias: label, tag: label, id: "-12345", text: value + "\nLin"});
  assert.equal(text(nodes.find(n => n.name === "w:body")!), value + "\nLinSam After");
});
it("does not turn other modern control kinds into text controls", async () => {
  const kinds = ["combobox", "dropdown", "picture"];
  const {controls, nodes} = inspect(await convert(document(kinds.map(kind => control(kind, `loext:${kind}="true"`)).join(""))));
  assert.equal(controls.length, 3);
  assert.ok([...elements(controls[0]!)].some(node => node.name === "w:comboBox"));
  assert.ok([...elements(controls[1]!)].some(node => node.name === "w:dropDownList"));
  assert.ok([...elements(controls[2]!)].some(node => node.name === "w:picture"));
  assert.equal(nodes.some(node => node.name === "w:text"), false);
  assert.equal(text(nodes.find(n => n.name === "w:body")!), kinds.join(""));
});

for (const mode of ["storage failure", "cancel control", "cancel publication"] as const)
it(`preserves source, prior output and scratch cleanup on ${mode}`, async t => {
  const input = fixture("text"), saved = encode("previous DOCX");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w:sdt>")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel control") controller.abort(failure);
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
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
