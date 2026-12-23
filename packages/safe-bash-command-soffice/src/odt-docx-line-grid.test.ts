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
import reference from "./fixtures/odt-line-grid/docx-reference.json" with {type: "json"};
import pdfReference from "./fixtures/odt-line-grid/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function nodes(bytes: Uint8Array, part = "word/document.xml") {
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(part))))];
}
async function convert(input: Uint8Array, from = "odt", to = "docx") {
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

for (const sample of reference.cases) it(`preserves the recorded WASM active page grid in DOCX: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-line-grid/${sample.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const docx = await convert(input), document = nodes(docx), sections = document.filter(node => node.localName === "sectPr");
  assert.equal(sections.length, 1);
  const grid = sections[0]!.children.find(node => node.localName === "docGrid");
  if (sample.grid.type === "lines") {
    assert.ok(grid);
    assert.equal(attr(grid, "type"), sample.grid.type);
    assert.equal(attr(grid, "linePitch"), sample.grid.linePitch);
    assert.equal(attr(grid, "charSpace"), undefined);
  } else assert.equal(grid, undefined);
  const size = sections[0]!.children.find(node => node.localName === "pgSz")!;
  assert.deepEqual([attr(size, "w"), attr(size, "h")], ["12240", "15840"]);
  const margins = sections[0]!.children.find(node => node.localName === "pgMar")!;
  for (const side of ["top", "bottom", "left", "right"]) assert.equal(attr(margins, side), "1440");
  const paragraphs = document.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(paragraph => {
    const snap = paragraph.children.find(node => node.localName === "pPr")?.children.find(node => node.localName === "snapToGrid");
    return !snap || !["false", "0", "off"].includes(attr(snap, "val") ?? "true");
  }), sample.snapToGrid);
  // Horizontal kerning has separate coverage; compare text, fonts and vertical flow.
  const expected = pdfReference.cases.find(entry => entry.name === sample.name)!;
  const pdf = await PdfDocument.load(await convert(docx, "docx", "pdf"));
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

it("exports default, named and automatic paragraph snapping with explicit resets", async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  for (const defaultSnap of [undefined, "false", "true"]) {
    const input = createStoredZipArchive({
      "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
        <style:default-style style:family="paragraph"><style:paragraph-properties ${defaultSnap ? `style:snap-to-layout-grid="${defaultSnap}"` : ""}/></style:default-style>
        <style:style style:name="Parent" style:family="paragraph"/>
        <style:style style:name="On" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties style:snap-to-layout-grid="true"/></style:style>
        <style:style style:name="Off" style:family="paragraph" style:parent-style-name="On"><style:paragraph-properties style:snap-to-layout-grid="false"/></style:style>
        </office:styles></office:document-styles>`),
      "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
        <style:style style:name="ResetOn" style:family="paragraph" style:parent-style-name="Off"><style:paragraph-properties style:snap-to-layout-grid="1"/></style:style>
        <style:style style:name="ResetOff" style:family="paragraph" style:parent-style-name="On"><style:paragraph-properties style:snap-to-layout-grid="0"/></style:style>
        <style:style style:name="Inherited" style:family="paragraph" style:parent-style-name="Off"/>
        <style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-size="14pt"/></style:style>
        </office:automatic-styles><office:body><office:text>${["", "Parent", "On", "Off", "ResetOn", "ResetOff", "Inherited", "ResetOn", "Parent"].map(style => `<text:p ${style ? `text:style-name="${style}"` : ""}><text:span text:style-name="Bold">Text</text:span></text:p>`).join("")}</office:text></office:body></office:document-content>`)
    });
    const docx = await convert(input), document = nodes(docx), expected = [defaultSnap !== "false", defaultSnap !== "false", true, false, true, false, false, true, defaultSnap !== "false"];
    const paragraphs = document.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(paragraph => {
      const properties = paragraph.children.find(node => node.localName === "pPr")!;
      const snap = properties.children.find(node => node.localName === "snapToGrid")!;
      assert.ok(snap);
      assert.ok(properties.children.indexOf(snap) < properties.children.findIndex(node => node.localName === "jc"));
      return attr(snap, "val") !== "false";
    }), expected);
    assert.equal(document.filter(node => node.localName === "t").map(node => node.text).join(""), "Text".repeat(expected.length));
    assert.equal(document.some(node => node.localName === "docGrid"), false);
    for (const run of document.filter(node => node.localName === "r")) {
      const properties = run.children.find(node => node.localName === "rPr")!;
      assert.ok(properties.children.some(node => node.localName === "b"));
      assert.equal(attr(properties.children.find(node => node.localName === "sz")!, "val"), "28");
    }
    const reread = nodes(await convert(docx, "docx", "odt"), "content.xml");
    assert.deepEqual(reread.filter(node => node.localName === "p").map(paragraph => {
      const style = reread.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
      return attr(style.children.find(node => node.localName === "paragraph-properties")!, "snap-to-layout-grid") !== "false";
    }), expected);
  }
});

it("exports inherited active-master grid defaults and overrides after columns in every section", async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  for (const [properties, pitch] of [
    ["", "312"], ['style:layout-grid-standard-mode="false"', "600"],
    ['style:layout-grid-base-height="18pt" style:layout-grid-ruby-height="6pt" style:layout-grid-lines="26"', "480"],
    ['style:layout-grid-mode="none"', undefined]
  ]) {
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:parent-style-name="Parent"/><style:style style:name="Columns" style:family="section"><style:section-properties><style:columns fo:column-count="2" fo:column-gap="12pt"/></style:section-properties></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">First</text:p><text:section text:name="Columns" text:style-name="Columns"><text:p>Second</text:p></text:section><text:p>Third</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-page-layout><style:page-layout-properties style:layout-grid-mode="line" style:layout-grid-standard-mode="true"/></style:default-page-layout><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Chosen"/></office:styles><office:automatic-styles><style:page-layout style:name="unused"><style:page-layout-properties style:layout-grid-mode="none" fo:page-width="900pt"/></style:page-layout><style:page-layout style:name="active"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="72pt" ${properties}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Unused" style:page-layout-name="unused"/><style:master-page style:name="Chosen" style:page-layout-name="active"/></office:master-styles></office:document-styles>`)
    });
    const sections = nodes(await convert(input)).filter(node => node.localName === "sectPr");
    assert.equal(sections.length, 3);
    for (const section of sections) {
      assert.equal(attr(section.children.find(node => node.localName === "pgSz")!, "w"), "12240");
      const grid = section.children.find(node => node.localName === "docGrid");
      if (pitch === undefined) assert.equal(grid, undefined);
      else {
        assert.ok(grid);
        assert.equal(attr(grid, "type"), "lines");
        assert.equal(attr(grid, "linePitch"), pitch);
        assert.ok(section.children.indexOf(grid) > section.children.findIndex(node => node.localName === "cols"));
      }
    }
  }
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
  it(`cleans up paragraph snapping and preserves existing DOCX on ${failure}`, async t => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-line-grid/off.odt", import.meta.url)));
    const previous = encode("existing DOCX"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), write = PagedStorage.prototype.write;
    let gridWritten = false;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (new TextDecoder().decode(bytes).includes('<w:snapToGrid w:val="false"')) {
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
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
      const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "storage") assert.equal((await operation).exitCode, 1);
      else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
      assert.ok(gridWritten);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    } finally {await fs.destroy();}
  });
