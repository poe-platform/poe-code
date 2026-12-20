import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function defaultProperties(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("styles.xml"))))];
  return nodes.find(node => node.localName === "default-style" && attr(node, "family") === "paragraph")!.children.find(node => node.localName === "text-properties")!;
}

// Recorded direct Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM exports,
// with both Noto CJK families supplied before initialization (not box glyphs).
// Noto CJK f8d157532fbfaeda587e826d4cd5b21a49186f7c:
// Sans SHA-256 2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b
// Serif SHA-256 2a2eae2628df83556c54018c41e20fa532c1b862c5256ae8b3f23feb918d12ca
// Adding only the Asian paragraph-default family made all eight ODT reopens
// pixel-exact at 144/288 DPI. CI checks the recorded family/text semantics.
for (const host of ["body", "table"]) for (const mode of ["default", "serif", "sans", "latin"])
it(`retains the recorded independent Asian default in ${host}-${mode}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-asian-default/${host}-${mode}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!, defaults = defaultProperties(output);
  assert.equal(attr(defaults, "font-family-asian"), "Noto Serif CJK SC");
  assert.equal(attr(defaults, "font-family"), "Arial");
  assert.equal(attr(defaults, "font-size"), "12pt");
  assert.equal(attr(defaults, "font-family-complex"), undefined);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const paragraph = nodes.find(node => node.localName === "p" && text(node).length)!;
  assert.equal(text(paragraph), mode === "latin" ? "Item 1" : "項目 1");
  const span = [...elements(paragraph)].find(node => node.localName === "span")!;
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
  const properties = style.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-family-asian"), mode === "serif" ? "Noto Serif CJK SC" : mode === "sans" ? "Noto Sans CJK SC" : undefined);
  assert.equal(attr(properties, "font-family"), "Arial");
  assert.equal(attr(properties, "font-family-complex"), "Noto Sans");
  assert.equal(attr(properties, "font-size"), "12pt");
  assert.deepEqual(input, original);
});

for (const mode of ["file", "storage", "cancel storage", "cancel publication", "input limit", "output limit"])
it(`keeps default Asian metadata bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-asian-default/table-default.docx", import.meta.url)));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:font-family-asian="Noto Serif CJK SC"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt:writer8", "/source.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (mode === "file") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.equal(attr(defaultProperties(await readFuseFile(backing, "/source.odt")), "font-family-asian"), "Noto Serif CJK SC");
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

for (const language of [undefined, "ja-JP", "zh-CN"]) it(`does not invent an Asian default for unqualified language ${language}`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>項目 1</w:t></w:r></w:p></w:body></w:document>'),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/>${language ? `<w:lang w:eastAsia="${language}"/>` : ""}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`)
  });
  const files = new Map([["/source.docx", input]]), result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(attr(defaultProperties(files.get("/source.odt")!), "font-family-asian"), undefined);
});

for (const [scope, selector, expected] of [
  ["defaults", 'w:eastAsia="Authored CJK"', "Authored CJK"],
  ["paragraph", 'w:eastAsia="A&amp;B &quot;CJK&quot;"', 'A&B "CJK"'],
  ["defaults", 'w:eastAsiaTheme="majorEastAsia"', "Noto Sans CJK SC"],
  ["paragraph", 'w:eastAsiaTheme="majorEastAsia"', "Noto Sans CJK SC"],
  ["character", 'w:eastAsiaTheme="majorEastAsia"', "Noto Sans CJK SC"],
  ["direct", 'w:eastAsia="Direct CJK"', "Direct CJK"]
]) it(`keeps ${scope} Asian selection above the qualified import default (${selector})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const selected = `<w:rFonts ${selector}/>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr>${scope === "direct" ? selected : scope === "character" ? '<w:rStyle w:val="Selected"/>' : ""}</w:rPr><w:t>項目 1</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:cs="DejaVu Sans"/><w:lang w:eastAsia="en-US"/>${scope === "defaults" ? selected : ""}</w:rPr></w:rPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${scope === "paragraph" ? selected : ""}</w:rPr></w:style>` +
      `<w:style w:type="character" w:styleId="Selected"><w:rPr>${selected}</w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/theme/theme1.xml": encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:majorFont><a:ea typeface="Noto Sans CJK SC"/></a:majorFont></a:fontScheme></a:themeElements></a:theme>')
  });
  const files = new Map([["/source.docx", input]]), result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  assert.equal(attr(defaultProperties(output), "font-family-asian"), scope === "defaults" || scope === "paragraph" ? expected : "Noto Serif CJK SC");
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const span = nodes.find(node => node.localName === "span" && !node.children.some(child => child.localName === "span"))!;
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
  const properties = style.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-family-asian"), expected);
  assert.equal(attr(properties, "font-family-complex"), "DejaVu Sans");
  assert.equal(text(span), "項目 1");
});

it("does not replace an unresolved authored Asian theme selector with the import default", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:t>項目 1</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:eastAsiaTheme="minorEastAsia"/><w:lang w:eastAsia="en-US"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`)
  });
  const files = new Map([["/source.docx", input]]), result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(attr(defaultProperties(files.get("/source.odt")!), "font-family-asian"), undefined);
});
