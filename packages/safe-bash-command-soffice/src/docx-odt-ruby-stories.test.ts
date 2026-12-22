import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-ruby-stories/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, story: string, alignment: string) {
  const entries = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const styles = parseXml(decode(entries.get("styles.xml")), {retainContent: true});
  const nodes = [...elements(styles)], master = nodes.find(node => node.localName === "master-page")!;
  assert.deepEqual(master.children.filter(node => text(node)).map(node => node.localName), [story]);
  assert.equal(text(content.find(node => node.localName === "body")!), "Body marker.");
  assert.equal(content.filter(node => node.localName === "ruby").length, 0);
  const rubies = [...elements(master)].filter(node => node.localName === "ruby");
  assert.equal(rubies.length, alignment === "plain" ? 0 : 1);
  assert.equal(text(master), alignment === "plain" ? "Before Base after" : "Before Basehint after");
  if (alignment === "plain") return;
  const ruby = rubies[0]!;
  assert.deepEqual(ruby.children.map(node => node.localName), ["ruby-base", "ruby-text"]);
  assert.equal(text(ruby.children[0]!), "Base");
  assert.equal(text(ruby.children[1]!), "hint");
  assert.equal(ruby.children[1]!.children.length, 0);
  const named = styles.children.find(node => node.localName === "styles")!;
  const annotation = named.children.find(node => attr(node, "name") === attr(ruby.children[1]!, "style-name"));
  assert.ok(annotation, "ruby annotation must use a named character style");
  assert.equal(attr(annotation.children[0]!, "font-size"), "6pt");
  assert.equal(attr(annotation.children[0]!, "font-family"), "Arial");
  const base = nodes.find(node => attr(node, "name") === attr(ruby.children[0]!.children[0]!, "style-name"))!;
  assert.equal(attr(base.children[0]!, "font-size"), "12pt");
  const properties = nodes.find(node => attr(node, "name") === attr(ruby, "style-name"))!.children[0]!;
  assert.equal(attr(properties, "ruby-align"), alignment === "distributeSpace" ? "distribute-space" : alignment);
  assert.equal(attr(properties, "ruby-position"), "above");
}

// Recorded LibreOffice WASM 2.7.2 exports and independent DOCX rereads retain
// Base/hint as typed ruby in the active story, Arial 12/6pt, and Body marker in body.
for (const story of ["header", "footer"])
for (const alignment of ["center", "left", "right", "distributeSpace", "plain"])
it(`preserves editable ${story} ${alignment} ruby in ODT`, async () => {
  const input = fixture(`${story}-${alignment}`), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, story, alignment);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps story ruby output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footer-center"), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:ruby-align="center"')) {
      reached = true;
      if (mode === "storage") throw failure;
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), "footer", "center");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

it("keeps adjacent story ruby groups, styled bases and Unicode annotations distinct", async () => {
  const annotation = " café  🙂 & < ".repeat(8);
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const run = (value: string, bold = false) => `<w:r><w:rPr>${bold ? "<w:b/>" : ""}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
  const ruby = (value: string) => `<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="distributeLetter"/><w:hps w:val="12"/><w:hpsBaseText w:val="24"/></w:rubyPr><w:rt>${run(value.slice(0, 100))}${run(value.slice(100))}</w:rt><w:rubyBase>${run("Base")}${run("Bold", true)}</w:rubyBase></w:ruby></w:r>`;
  const entries = readZipArchiveEntries(fixture("header-center"));
  entries.set("word/header1.xml", new TextEncoder().encode(`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>${run("Before ")}${ruby(annotation)}${ruby("next")}${run(" after")}</w:p><w:p>${ruby("last")}</w:p></w:hdr>`));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const styles = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml")), {retainContent: true}))];
  const rubies = styles.filter(node => node.localName === "ruby");
  assert.deepEqual(rubies.map(node => text(node.children[1]!)), [annotation, "next", "last"]);
  for (const ruby of rubies) {
    assert.deepEqual(ruby.children[0]!.children.map(text), ["Base", "Bold"]);
    const properties = ruby.children[0]!.children.map(span => styles.find(node => attr(node, "name") === attr(span, "style-name"))!.children[0]!);
    assert.deepEqual(properties.map(node => attr(node, "font-weight")), ["normal", "bold"]);
    assert.deepEqual(properties.map(node => attr(node, "font-size")), ["12pt", "12pt"]);
    assert.equal(attr(styles.find(node => attr(node, "name") === attr(ruby, "style-name"))!.children[0]!, "ruby-align"), "distribute-letter");
  }
  assert.deepEqual(input, original);
});
