import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-dropdown/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-dropdown/${name}.docx`, import.meta.url)));
const loext = "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0";
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(node.attributes.find(a => a.localName === "c")?.value ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  assert.equal(nodes[0]!.attributes.find(a => a.name === "xmlns:loext")?.value, loext);
  const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.filter(a => a.name.startsWith("loext:")).map(a => [a.localName, a.value]));
  assert.equal(nodes.some(node => node.localName === "drop-down"), false, "modern controls must not become legacy ODT fields");
  return {
    controls: nodes.filter(node => node.name === "loext:content-control").map(node => ({
      attributes: attributes(node), items: node.children.filter(child => child.localName === "list-item").map(child => {
        assert.equal(child.name, "loext:list-item"); return attributes(child);
      }), text: text(node)
    })),
    paragraphs: nodes.filter(node => node.localName === "p").map(text)
  };
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "odt", "/input.docx"];
  if (route === "bytes") {
    const files = new Map([["/input.docx", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return inspect(files.get("/input.odt")!);
  }
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return inspect(await readFuseFile(fs, "/input.odt"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM output; the reference converter never runs in tests.
for (const sample of reference.cases) it(`retains recorded DOCX dropdown semantics in ODT: ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  assert.deepEqual(await convert(input), {controls: sample.controls, paragraphs: sample.paragraphs});
});
for (const route of ["file", "bytes"] as const) it(`retains dropdown identity and choices through the ${route} API`, async () => {
  const sample = reference.cases[0]!;
  assert.deepEqual(await convert(fixture(sample.name), route), {controls: sample.controls, paragraphs: sample.paragraphs});
});

it("streams distinct escaped labels and values across styled runs and adjacent empty controls", async t => {
  const label = '🚀 R&D <draft> "quoted" '.repeat(1000), value = 'stored & "value" '.repeat(1000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:sdt><w:sdtPr><w:alias w:val="Choice &amp; name"/><w:tag w:val="tag"/><w:id w:val="12"/><w:dropDownList><w:listItem w:displayText="${escape(label)}" w:value="${escape(value)}"/><w:listItem w:displayText="" w:value=""/></w:dropDownList></w:sdtPr><w:sdtContent><w:r><w:t>Tay</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>lor</w:t></w:r></w:sdtContent></w:sdt><w:sdt><w:sdtPr><w:id w:val="13"/><w:dropDownList/></w:sdtPr><w:sdtContent/></w:sdt><w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body></w:document>`)});
  const result = await convert(input);
  assert.deepEqual(result.controls.map(control => [control.attributes.id, control.text, control.items]), [
    ["12", "Taylor", [{"display-text": label, value}, {"display-text": "", value: ""}]], ["13", "", []]
  ]);
  assert.equal(result.controls[0]!.attributes.alias, "Choice & name");
  assert.ok(result.controls.every(control => control.attributes.dropdown === "true" && control.attributes.combobox === undefined));
  assert.deepEqual(result.paragraphs, ["Before Taylor After"]);
});

for (const failure of ["storage", "cancel", "publication", "output limit"] as const)
it(`preserves source, destination, and scratch cleanup on dropdown ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("dropdown"), previous = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<loext:list-item")) {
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
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage") assert.equal((await pending).exitCode, 1);
    else await assert.rejects(pending, error => failure === "output limit" ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
    if (failure !== "output limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
