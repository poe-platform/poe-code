import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import reference from "./fixtures/docx-line-grid/odt-reference.json" with {type: "json"};
import pdfReference from "./fixtures/docx-line-grid/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function nodes(bytes: Uint8Array, part: string) {
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(part))))];
}
async function convert(input: Uint8Array, from = "docx", to = "odt") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  let stderr = "";
  try {
    await writeFuseFile(fs, `/input.${from}`, input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal,
      command: "soffice", env: {}, ...createCommandArguments(["--headless", "--convert-to", to, `/input.${from}`]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, `/input.${from}`), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${from}`, `input.${to}`].sort());
    return await readFuseFile(fs, `/input.${to}`);
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`retains recorded WASM page grid and paragraph snapping in ODT: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-line-grid/${sample.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const odt = await convert(input), styles = nodes(odt, "styles.xml"), content = nodes(odt, "content.xml");
  assert.deepEqual(content.filter(node => node.localName === "p").map(paragraph => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    return attr(style.children.find(node => node.localName === "paragraph-properties")!, "snap-to-layout-grid") !== "false";
  }), sample.snapToGrid);
  const paragraph = content.find(node => node.localName === "p")!;
  const paragraphStyle = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
  const master = styles.find(node => node.localName === "master-page" && attr(node, "name") === attr(paragraphStyle, "master-page-name"))!;
  const layout = styles.find(node => node.localName === "page-layout" && attr(node, "name") === attr(master, "page-layout-name"))!;
  const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
  assert.equal(attr(master, "name"), "Standard");
  for (const [name, value] of Object.entries({"page-width": 612, "page-height": 792, "margin-top": 72, "margin-bottom": 72, "margin-left": 72, "margin-right": 72}))
    assert.equal(odtLength(attr(properties, name)!), value);
  assert.equal(attr(properties, "layout-grid-mode") ?? "none", sample.grid.mode);
  if (sample.grid.mode === "line") {
    assert.equal(attr(properties, "layout-grid-lines"), sample.grid.lines);
    for (const name of ["base-height", "ruby-height"] as const)
      assert.equal(Math.round(odtLength(attr(properties, `layout-grid-${name}`)!) * 20), Math.round(odtLength(sample.grid[name]) * 20));
    const defaults = styles.find(node => node.localName === "default-page-layout")!;
    assert.equal(attr(defaults.children[0]!, "layout-grid-standard-mode"), reference.standardMode);
  }
  // Qualify vertical layout after editable export, independently of kerning.
  const pdf = await PdfDocument.load(await convert(odt, "odt", "pdf"));
  const expected = pdfReference.cases.find(entry => entry.name === sample.name)!;
  assert.equal(pdf.pageCount, expected.pages.length);
  for (const [index, page] of expected.pages.entries()) {
    const actual = pdf.getPage(index), glyphs = (await actual.evaluateDisplayList()).glyphs.filter(glyph => glyph.unicode.trim());
    assert.deepEqual([actual.width, actual.height], page.size);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), page.spans.map(span => [...span.text].filter(char => char.trim()).join("")).join(""));
    let offset = 0;
    for (const span of page.spans) for (const character of span.text) {
      if (!character.trim()) continue;
      const glyph = glyphs[offset++]!;
      assert.equal(glyph.fontName, "Carlito-Regular");
      assert.equal(glyph.fontSize, span.size);
      assert.ok(Math.abs(actual.height - glyph.baselineY - span.origin[1]!) < 0.06, `baseline: ${actual.height - glyph.baselineY} != ${span.origin[1]}`);
    }
  }
});

it("exports document-default snapping, inherited resets and direct overrides without changing run styles", async () => {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-line-grid/plain.docx", import.meta.url))));
  const paragraph = (properties: string) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t>Text</w:t></w:r></w:p>`;
  parts.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:docDefaults><w:pPrDefault><w:pPr><w:snapToGrid w:val="false"/></w:pPr></w:pPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:styleId="On"><w:pPr><w:snapToGrid/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="On"/></w:style>
    <w:style w:type="paragraph" w:styleId="Off"><w:basedOn w:val="Child"/><w:pPr><w:snapToGrid w:val="off"/></w:pPr></w:style>
    </w:styles>`));
  const body = ["", '<w:snapToGrid w:val="on"/>', '<w:pStyle w:val="Child"/>', '<w:pStyle w:val="Off"/>',
    '<w:pStyle w:val="Child"/><w:snapToGrid w:val="0"/>', '<w:pStyle w:val="Off"/><w:snapToGrid w:val="1"/>'].map(paragraph).join("");
  parts.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`));
  const odt = await convert(createStoredZipArchive(Object.fromEntries(parts))), content = nodes(odt, "content.xml");
  const paragraphs = content.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(paragraph => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    return attr(style.children.find(node => node.localName === "paragraph-properties")!, "snap-to-layout-grid") !== "false";
  }), [false, true, true, false, false, true]);
  const runStyles = paragraphs.map(paragraph => {
    const span = paragraph.children.find(node => node.localName === "span")!;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    return style.children.find(node => node.localName === "text-properties")!.attributes;
  });
  for (const properties of runStyles) assert.deepEqual(properties, runStyles[0]);
  assert.ok(nodes(odt, "styles.xml").filter(node => node.localName === "page-layout-properties").every(node => attr(node, "layout-grid-mode") !== "line"));
});

it("binds distinct page layouts when only the section grid changes or becomes disabled", async () => {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-line-grid/plain.docx", import.meta.url))));
  const body = ["360", "480", "default", "missing"].map((pitch, index) => {
    const grid = pitch === "missing" ? '<w:docGrid w:linePitch="480"/>' : `<w:docGrid w:type="${pitch === "default" ? "default" : "lines"}" w:linePitch="${pitch === "default" ? 480 : pitch}"/>`;
    const section = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/>${grid}</w:sectPr>`;
    return `<w:p><w:pPr>${index < 3 ? section : ""}</w:pPr><w:r><w:t>Section ${index}</w:t></w:r></w:p>${index === 3 ? section : ""}`;
  }).join("");
  parts.set("word/document.xml", encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`));
  const odt = await convert(createStoredZipArchive(Object.fromEntries(parts))), styles = nodes(odt, "styles.xml"), content = nodes(odt, "content.xml");
  const grids = content.filter(node => node.localName === "p").map(paragraph => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const master = styles.find(node => node.localName === "master-page" && attr(node, "name") === attr(style, "master-page-name"))!;
    const layout = styles.find(node => node.localName === "page-layout" && attr(node, "name") === attr(master, "page-layout-name"))!;
    const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
    return [attr(properties, "layout-grid-mode") ?? "none", attr(properties, "layout-grid-lines")];
  });
  assert.deepEqual(grids, [["line", "36"], ["line", "26"], ["none", undefined], ["none", undefined]]);
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
  it(`cleans up grid export and preserves existing ODT on ${failure}`, async t => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/docx-line-grid/off.docx", import.meta.url)));
    const previous = encode("existing ODT"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), write = PagedStorage.prototype.write;
    let gridWritten = false;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (new TextDecoder().decode(bytes).includes('style:snap-to-layout-grid="false"')) {
        gridWritten = true;
        if (failure === "cancellation") controller.abort();
        if (failure === "storage") throw new Error("grid storage failed");
      }
      return write.call(this, position, bytes);
    });
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
    };
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
      const operation = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "storage") assert.equal((await operation).exitCode, 1);
      else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
      assert.ok(gridWritten);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    } finally {await fs.destroy();}
  });
