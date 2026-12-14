import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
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
function inspect(output: Uint8Array, context = "body") {
  const parts = readZipArchiveEntries(output);
  const nodes = ["content.xml", "styles.xml"].flatMap(path => [...elements(parseXml(decode(parts.get(path)), {retainContent: true}))]);
  const root = nodes.find(node => node.localName === context)!;
  assert.ok(root);
  const spans = [...elements(root)].filter(node => node.localName === "span").map(node => {
    const style = nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"));
    const properties = style?.children.find(node => node.localName === "text-properties");
    return {text: text(node), display: properties && attr(properties, "display")};
  });
  return {text: text(root), spans, spaces: [...elements(root)].filter(node => node.localName === "s").length};
}
function document(font: string, flags: readonly boolean[], context = "body", off = "0") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = `<w:p>${["AV ", "VA", " AV"].map((text, index) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/>${flags[index] ? `<w:vanish w:val="${off}"/>` : ""}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p>`;
  const story = context === "header" || context === "footer";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${story ? "<w:p/>" : context === "table-cell" ? `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}<w:sectPr>${story ? `<w:${context}Reference w:type="default" r:id="story"/>` : ""}</w:sectPr></w:body></w:document>`),
    ...story ? {
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${context}" Target="${context}.xml"/></Relationships>`),
      [`word/${context}.xml`]: encode(`<w:${context === "header" ? "hdr" : "ftr"} ${ns}>${paragraph}</w:${context === "header" ? "hdr" : "ftr"}>`)
    } : {}
  });
}
async function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return files.get("/source.odt")!;
}

// LibreOffice WASM 2.7.2 records: preserving these display properties restores
// the Arial/Times glyph positions; all/none and Courier are control cases.
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const [mode, flags] of Object.entries({outer: [true, false, true], middle: [false, true, false], all: [true, true, true], none: [false, false, false]}))
it(`retains explicit visible run boundaries (${font}, ${mode})`, async () => {
  const result = inspect(await convert(document(font, flags)));
  assert.equal(result.text, "AV VA AV");
  assert.equal(result.spaces, 2);
  assert.deepEqual(result.spans, mode === "all" || mode === "none"
    ? [{text: "AV VA AV", display: mode === "all" ? "true" : undefined}]
    : ["AV ", "VA", " AV"].map((text, index) => ({text, display: flags[index] ? "true" : undefined})));
});

it("retains visible reset boundaries in the longer Arial control", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-hidden-content/odt-hidden-plain.docx", import.meta.url)));
  assert.deepEqual(inspect(await convert(input)).spans, [
    {text: "Before ", display: "true"}, {text: "HiddenProbe", display: undefined}, {text: " After", display: "true"}
  ]);
});

it("keeps an otherwise unstyled visible reset and ignores historical visibility", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>
    <w:r><w:t>A</w:t></w:r>
    <w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>B</w:t><w:t>C</w:t></w:r>
    <w:r><w:rPr><w:rPrChange><w:rPr><w:vanish w:val="0"/></w:rPr></w:rPrChange></w:rPr><w:t>D</w:t></w:r>
    <w:r><w:t>E</w:t></w:r>
    </w:p></w:body></w:document>`)});
  const result = inspect(await convert(input));
  assert.equal(result.text, "ABCDE");
  assert.deepEqual(result.spans.filter(span => span.display !== undefined), [{text: "BC", display: "true"}]);
});

for (const context of ["table-cell", "header", "footer"])
it(`preserves visible reset boundaries in ${context}`, async () => {
  const result = inspect(await convert(document("Arial", [true, false, true], context, "off")), context);
  assert.deepEqual(result.spans, [{text: "AV ", display: "true"}, {text: "VA", display: undefined}, {text: " AV", display: "true"}]);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps visible reset output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("Arial", [true, false, true], "body", "false"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('text:display="true"')) {
      reached = true;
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")).spans, [{text: "AV ", display: "true"}, {text: "VA", display: undefined}, {text: " AV", display: "true"}]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
