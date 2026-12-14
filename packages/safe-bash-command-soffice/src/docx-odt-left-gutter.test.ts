import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const source = async (gutter: number, wrapped = false) => new Uint8Array(await readFile(new URL(`./fixtures/docx-left-gutter/column-limits-next-gutter-${gutter * 20}-rtl0-c1${wrapped ? "-wrap" : ""}.docx`, import.meta.url)));
function inspect(output: Uint8Array, input: Uint8Array, gutter: number) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const master = styles.find(node => node.localName === "master-page")!;
  const layout = styles.find(node => node.localName === "page-layout" && attr(node, "name") === attr(master, "page-layout-name"))!;
  const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
  // LibreOffice WASM 2.7.2 records 1.528in / 0.278in for the 20pt gutter:
  // the serialized left margin includes the separately editable gutter.
  assert.equal(attr(properties, "margin-left"), `${90 + gutter}pt`);
  assert.equal(attr(properties, "margin-gutter") ?? "0pt", `${gutter}pt`);
  if (gutter) assert.equal(properties.attributes.find(attribute => attribute.localName === "margin-gutter")!.namespace, "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0");
  assert.equal(attr(properties, "margin-right"), "90pt");
  assert.equal(attr(properties, "margin-top"), "72pt");
  assert.equal(attr(properties, "margin-bottom"), "72pt");
  assert.equal(attr(properties, "page-width"), "612pt");
  assert.equal(attr(properties, "page-height"), "792pt");
  const original = [...elements(parseXml(decode(readZipArchiveEntries(input).get("word/document.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), original.filter(node => node.localName === "p").map(text));
}
for (const gutter of [0, 20]) for (const wrapped of [false, true]) it(`retains editable left gutter ${gutter}pt (${wrapped ? "wrapped" : "short"})`, async () => {
  const input = await source(gutter, wrapped), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, gutter);
  assert.deepEqual(input, original);
});
for (const flag of ["0", "false", "off"]) it(`keeps disabled top and right gutter flags on the left (${flag})`, async () => {
  const original = await source(20), parts = readZipArchiveEntries(original);
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace("</w:sectPr>", `<w:rtlGutter w:val="${flag}"/></w:sectPr>`)));
  parts.set("word/settings.xml", encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:gutterAtTop w:val="${flag}"/></w:settings>`));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, 20);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps left-gutter ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source(20, true), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<style:page-layout-properties ")) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, 20);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
