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
const source = async (gutter: number, wrapped = false, side = "left", columns = 1) => new Uint8Array(await readFile(new URL(side === "top"
  ? `./fixtures/docx-top-gutter/binding-page-next-top-c${columns}-g${gutter * 20}-v1-${wrapped ? "flow" : "short"}.docx`
  : `./fixtures/docx-${side}-gutter/column-limits-next-gutter-${gutter * 20}-rtl${side === "right" ? 1 : 0}-c${columns}${wrapped ? "-wrap" : ""}.docx`, import.meta.url)));
function inspect(output: Uint8Array, input: Uint8Array, gutter: number, side = "left") {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const master = styles.find(node => node.localName === "master-page")!;
  const layout = styles.find(node => node.localName === "page-layout" && attr(node, "name") === attr(master, "page-layout-name"))!;
  const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
  // LibreOffice WASM 2.7.2 records 1.528in / 0.278in for the 20pt gutter:
  // the selected serialized margin includes the separately editable gutter.
  assert.equal(attr(properties, "margin-left"), `${90 + (side === "left" ? gutter : 0)}pt`);
  assert.equal(attr(properties, "margin-gutter") ?? "0pt", `${gutter}pt`);
  if (gutter) assert.equal(properties.attributes.find(attribute => attribute.localName === "margin-gutter")!.namespace, "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0");
  assert.equal(attr(properties, "margin-right"), `${90 + (side === "right" ? gutter : 0)}pt`);
  // Writer decodes lr-tb on the page layout as a right gutter. It does not
  // reverse the body paragraphs or section columns.
  assert.equal(attr(properties, "writing-mode"), side === "right" ? "lr-tb" : undefined);
  assert.ok([...content, ...styles].filter(node => node.localName === "paragraph-properties").every(node => [undefined, "lr-tb"].includes(attr(node, "writing-mode"))));
  assert.ok([...content, ...styles].filter(node => node.localName === "section-properties").every(node => !attr(node, "writing-mode")));
  assert.equal(attr(properties, "margin-top"), `${72 + (side === "top" ? gutter : 0)}pt`);
  if (side === "top") {
    const settings = [...elements(parseXml(decode(parts.get("settings.xml")), {retainContent: true}))];
    const top = settings.find(node => node.localName === "config-item" && attr(node, "name") === "GutterAtTop")!;
    assert.equal(attr(top, "type"), "boolean");
    assert.equal(text(top), "true");
    const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
    assert.ok(manifest.some(node => attr(node, "full-path") === "settings.xml" && attr(node, "media-type") === "text/xml"));
  }
  assert.equal(attr(properties, "margin-bottom"), "72pt");
  assert.equal(attr(properties, "page-width"), "612pt");
  const original = [...elements(parseXml(decode(readZipArchiveEntries(input).get("word/document.xml")), {retainContent: true}))];
  assert.equal(attr(properties, "page-height"), `${Number(attr(original.find(node => node.localName === "pgSz")!, "h")) / 20}pt`);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), original.filter(node => node.localName === "p").map(text));
}
for (const side of ["left", "right", "top"]) for (const gutter of [0, 20]) for (const wrapped of [false, true]) it(`retains editable ${side} gutter ${gutter}pt (${wrapped ? "wrapped" : "short"})`, async () => {
  const input = await source(gutter, wrapped, side), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, gutter, side);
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
for (const flag of ["", ' w:val="1"', ' w:val="true"', ' w:val="on"']) it(`retains the right binding edge without reversing columns (${flag || "omitted value"})`, async () => {
  const parts = readZipArchiveEntries(await source(20, true, "left", 2));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('<w:rtlGutter w:val="0"/>', `<w:rtlGutter${flag}/>`)));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, 20, "right");
  const content = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"))))];
  const styles = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml"))))];
  assert.ok([...content, ...styles].some(node => node.localName === "columns" && attr(node, "column-count") === "2"));
});
for (const side of ["right", "top"]) for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps ${side}-gutter ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source(20, side === "right", side), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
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
      inspect(await readFuseFile(backing, "/source.odt"), input, 20, side);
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

for (const gutter of [10, 40]) for (const flag of ["", ' w:val="1"', ' w:val="true"', ' w:val="on"'])
it(`retains a ${gutter}pt top gutter ahead of the right binding setting (${flag || "omitted value"})`, async () => {
  const parts = readZipArchiveEntries(await source(20));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('w:gutter="400"', `w:gutter="${gutter * 20}"`).replace('<w:rtlGutter w:val="0"/>', '<w:rtlGutter/>')));
  parts.set("word/settings.xml", encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:gutterAtTop${flag}/></w:settings>`));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, gutter, "top");
});

for (const gutter of [10, 40]) for (const delta of [-1, 0, 1])
it(`preserves the three-line height boundary with a ${gutter}pt top gutter (${delta} twips)`, async () => {
  const parts = readZipArchiveEntries(await source(20, false, "top"));
  let xml = decode(parts.get("word/document.xml"));
  const paragraph = xml.slice(xml.indexOf("<w:p>"), xml.indexOf("</w:p>") + 6);
  // WASM 2.7.2 rereads both exporters as two pages below 54pt, one at/above it.
  // Each of the three paragraphs has an exact 18pt line height.
  const height = (198 + gutter) * 20 + delta;
  xml = xml.replace(paragraph, paragraph + paragraph.replace("001", "002") + paragraph.replace("001", "003"));
  parts.set("word/document.xml", encode(xml.replace('w:h="15840"', `w:h="${height}"`).replace('w:gutter="400"', `w:gutter="${gutter * 20}"`)));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, gutter, "top");
});
for (const delta of [-1, 0, 1]) it(`keeps the physical top-gutter body-height boundary atomic (${delta} twips)`, async () => {
  const parts = readZipArchiveEntries(await source(20, false, "top"));
  // Two 72pt margins and the 20pt gutter leave no physical body at 164pt.
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('w:h="15840"', `w:h="${164 * 20 + delta}"`)));
  const input = createStoredZipArchive(Object.fromEntries(parts)), original = input.slice(), saved = encode("existing ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, delta <= 0 ? 1 : 0, result.stderr);
  if (delta <= 0) {
    assert.ok(result.stderr.includes("leaves no usable body area"), result.stderr);
    assert.deepEqual(files.get("/source.odt"), saved);
  } else inspect(files.get("/source.odt")!, input, 20, "top");
  assert.deepEqual(input, original);
});
