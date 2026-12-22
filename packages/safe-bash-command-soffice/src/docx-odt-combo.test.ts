import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-combo/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-combo/${id}.docx`, import.meta.url)));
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
function controls(nodes: XmlElement[]) {
  return nodes.filter(node => node.name === "loext:content-control").map(node => ({
    attributes: Object.fromEntries(node.attributes.map(a => [a.localName, a.value])),
    choices: node.children.filter(child => child.name === "loext:list-item").map(child => Object.fromEntries(child.attributes.map(a => [a.localName, a.value]))),
    text: body(node)
  }));
}
// Exact recorded control properties; the reference independently reread these
// as w:comboBox and editable PDF fields, including the Morgan ODT edit.
for (const sample of reference.cases) it(`retains recorded editable combo ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const nodes = await convert(input);
  assert.deepEqual(controls(nodes), sample.controls);
  assert.deepEqual(nodes.filter(n => n.name === "text:p").map(body), [`Before ${sample.controls[0]?.text ?? "Alex"} After`, "Unchanged ordinary text."]);
  assert.equal(nodes.some(n => n.localName === "fieldmark" || n.localName === "drop-down"), false);
});
for (const route of ["file", "bytes"] as const) it(`retains editable combo through ${route}`, async () => {
  assert.deepEqual(controls(await convert(fixture("combo"), route)), reference.cases[0]!.controls);
});
it("streams exact label/value pairs and keeps adjacent empty combos distinct", async t => {
  const label = '🚀 R&D <draft> "quoted"\n\t'.repeat(800), value = "stored\rvalue";
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;").replaceAll("\r", "&#13;");
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const control = (choices: string, content: string) => `<w:sdt><w:sdtPr><w:alias w:val="${escape(label)}"/><w:id w:val="7"/><w:comboBox>${choices}</w:comboBox></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const choice = `<w:listItem w:displayText="${escape(label)}" w:value="${escape(value)}"/>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${control(choice + choice + '<w:listItem w:displayText="" w:value="empty"/>', '<w:r><w:t>Mor</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>gan</w:t></w:r>')}${control("", "")}${control("", "")}<w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body></w:document>`)});
  const nodes = await convert(input);
  const attributes = {alias: label, id: "7", combobox: "true", dropdown: "true"};
  assert.deepEqual(controls(nodes), [
    {attributes, choices: [{"display-text": label, value}, {"display-text": label, value}, {"display-text": "", value: "empty"}], text: "Morgan"},
    {attributes, choices: [], text: ""}, {attributes, choices: [], text: ""}
  ]);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(body), ["Morgan After"]);
  const boldSpan = nodes.find(node => node.name === "text:span" && body(node) === "gan");
  assert.ok(boldSpan);
  const style = nodes.find(node => node.name === "style:style" && attr(node, "name") === attr(boldSpan, "style-name"));
  assert.equal(attr(style!.children.find(node => node.name === "style:text-properties")!, "font-weight"), "bold");
});

for (const mode of ["storage failure", "cancel combo", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("combo"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("loext:list-item")) {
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
