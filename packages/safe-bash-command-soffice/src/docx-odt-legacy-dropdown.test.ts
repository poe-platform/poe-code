import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-legacy-dropdown/odt-reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-legacy-dropdown/${id}.docx`, import.meta.url)));
function body(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? body(part) : part.kind === "text" ? part.text : "").join("");
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command") {
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>(), original = input.slice();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  const args = ["--headless", "--convert-to", "odt", "/input.docx"], files = new Map([["/input.docx", input]]);
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: backing, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.equal(scratch.size, 0);
    if (route !== "bytes") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return [...elements(parseXml(decode(readZipArchiveEntries(route === "bytes" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt")).get("content.xml")), {retainContent: true}))];
  } finally {await fs.destroy();}
}
function fields(nodes: XmlElement[]) {
  return nodes.filter(n => n.localName === "fieldmark").map(node => ({name: attr(node, "name"), type: attr(node, "type"),
    params: node.children.map(param => {assert.equal(param.localName, "param"); return [attr(param, "name"), attr(param, "value")];})}));
}
for (const sample of reference.cases) it(`retains recorded legacy dropdown ${sample.id}`, async () => {
  const input = fixture(sample.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const nodes = await convert(input);
  assert.deepEqual(fields(nodes), [{name: sample.name, type: sample.type, params: sample.params}]);
  assert.deepEqual(nodes.filter(n => n.localName === "p").map(body), ["Before  After", "Unchanged ordinary text."]);
  assert.equal(nodes.some(n => n.localName === "drop-down"), false);
});
for (const route of ["file", "bytes"] as const) it(`retains legacy dropdown through ${route}`, async () => {
  const sample = reference.cases[0]!;
  assert.deepEqual(fields(await convert(fixture(sample.id), route)), [{name: sample.name, type: sample.type, params: sample.params}]);
});

it("streams escaped choices and prompts and keeps adjacent empty fields", async t => {
  const label = '🚀 R&D <draft> "quoted"\n\t'.repeat(1000), prompt = 'A&B "choice"';
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const field = (name: string, entries: string) => `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="${escape(name)}"/><w:helpText w:val="${escape(label)}"/><w:ddList>${entries}</w:ddList></w:ffData></w:fldChar></w:r><w:r><w:instrText> FORMDROPDOWN </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${field(prompt, `<w:result w:val="1"/><w:listEntry w:val="${escape(label)}"/><w:listEntry w:val="${escape(label)}"/>`)}${field("Empty", "")}</w:p></w:body></w:document>`)});
  const nodes = await convert(input);
  assert.deepEqual(fields(nodes), [
    {name: prompt, type: "vnd.oasis.opendocument.field.FORMDROPDOWN", params: [["Dropdown_ListEntry", label], ["Dropdown_ListEntry", label], ["Dropdown_Selected", "1"], ["Help", label]]},
    {name: "Empty", type: "vnd.oasis.opendocument.field.FORMDROPDOWN", params: [["Dropdown_Selected", "0"], ["Help", label]]}
  ]);
  assert.deepEqual(nodes.filter(n => n.localName === "p").map(body), [""]);
});

it("keeps the dropdown's character formatting", async () => {
  const entries = readZipArchiveEntries(fixture("dropdown"));
  const source = decode(entries.get("word/document.xml"));
  entries.set("word/document.xml", encode(source.replace('<w:r><w:fldChar w:fldCharType="separate"', '<w:r><w:rPr><w:sz w:val="48"/><w:color w:val="3466A3"/></w:rPr><w:fldChar w:fldCharType="separate"')));
  const nodes = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const span = nodes.find(n => n.localName === "span" && n.children.some(child => child.localName === "fieldmark"));
  assert.ok(span);
  const style = nodes.find(n => n.localName === "style" && attr(n, "name") === attr(span, "style-name"));
  assert.ok(style);
  const properties = style.children.find(n => n.localName === "text-properties")!;
  assert.equal(attr(properties, "font-size"), "24pt");
  assert.equal(attr(properties, "color"), "#3466a3");
});

it("keeps unrelated field caches opaque", async () => {
  const entries = readZipArchiveEntries(fixture("dropdown"));
  entries.set("word/document.xml", encode(decode(entries.get("word/document.xml")).replace("FORMDROPDOWN", "UNKNOWN")));
  const nodes = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.deepEqual(fields(nodes), []);
  assert.deepEqual(nodes.filter(n => n.localName === "p").map(body), ["Before STALE After", "Unchanged ordinary text."]);
});

for (const mode of ["storage failure", "cancel dropdown", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("dropdown"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("Dropdown_ListEntry")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel dropdown") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
