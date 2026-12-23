import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {openRetainedXml} from "@poe-code/office-xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {OfficeXml} from "./retained-office-xml.js";
import {retainDocxRunProperties} from "./retained-docx-run-properties.js";
import samples from "./fixtures/docx-character-style-position/metrics.json" with {type: "json"};

async function resolve(input: Uint8Array, part: string) {
  const entries = readZipArchiveEntries(input), fs = createMemoryFuseFileSystem();
  const context = {fs, cwd: "/", env: {}, signal: new AbortController().signal};
  const storage = new PagedStorage(context);
  const documents = [];
  try {
    const indexes = [];
    for (const name of [part, "word/styles.xml"]) {
      const xml = await openRetainedXml(toByteSource(entries.get(name)!), {signal: context.signal, workingStorage: {fs, directory: "/"}});
      documents.push(xml);
      const index = new OfficeXml(xml, storage, context.signal);
      await index.retain(); indexes.push(index);
    }
    const content = indexes[0]!;
    const properties = await retainDocxRunProperties(content, indexes[1], storage, context, true, true);
    const runs = [];
    for await (const node of content.elements(0, content.count, ["t"])) {
      const active = (await properties!.runs.get(BigInt(node.name.start)))!;
      runs.push({script: Number(active >> 48n & 3n), size: Number(active >> 5n & 2047n) / 2});
    }
    return runs;
  } finally {
    for (const document of documents) await document.close();
    await storage.close(); await fs.destroy();
  }
}

async function convert(input: Uint8Array, format: "pdf" | "odt") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(input, original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function textContent(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? textContent(part) : part.kind === "text" ? part.text : "").join("");
}

// Exact source DOCX files and compact measurements from LibreOffice WASM 24.8.8,
// @matbee/libreoffice-converter 2.7.2, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Character-style position=6 and vertAlign=superscript are pixel-equivalent there.
for (const sample of samples) {
  const lower = sample.name.includes("-lower-");
  it(`resolves automatic ${lower ? "subscript" : "superscript"} before story overrides: ${sample.story} ${sample.mode}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-character-style-position/${sample.name}.docx`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const part = sample.story === "body" ? "word/document.xml" : `word/${sample.story}1.xml`;
    assert.deepEqual(await resolve(input, part), [{script: lower ? 2 : 1, size: 18}, {script: 0, size: 18}]);
  });

  // Explicit zero in headers/footers has a separate downstream override defect.
  // These cases verify the resolver above, without claiming end-to-end parity.
  if (sample.story !== "body" && sample.mode === "inherited-reset") continue;
  it(`exports recorded ${lower ? "subscript" : "superscript"} and adjacent Normal in PDF/ODT: ${sample.story} ${sample.mode}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-character-style-position/${sample.name}.docx`, import.meta.url)));
    const pdf = PdfDocument.load(await convert(input, "pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    for (const span of sample.spans) {
      const start = text.indexOf(span.text);
      assert.ok(start >= 0, span.text);
      const glyph = glyphs[start]!;
      assert.ok(Math.abs(glyph.matrix[4] - span.origin[0]!) < 0.01, span.text + " x");
      assert.ok(Math.abs(792 - glyph.baselineY - span.origin[1]!) < 0.01, span.text + " baseline");
      for (const item of glyphs.slice(start, start + span.text.length)) {
        assert.equal(item.fontName, span.font);
        assert.ok(Math.abs(item.fontSize - span.size) < 0.001, span.text + " size");
      }
    }
    const parts = readZipArchiveEntries(await convert(input, "odt"));
    const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))]);
    for (const [text, position] of [["Mixed Case", lower ? "sub 58%" : "super 58%"], [" Normal", undefined]] as const) {
      const span = nodes.find(node => node.localName === "span" && textContent(node) === text && !node.children.some(child => child.localName === "span"));
      assert.ok(span, text);
      const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
      const properties = style?.children.find(node => node.localName === "text-properties");
      assert.ok(properties, text);
      assert.equal(attr(properties, "text-position"), position);
      assert.equal(attr(properties, "font-size"), "18pt");
      assert.equal(attr(properties, "font-family"), "Arial");
    }
  });
}

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
for (const [parent, child, direct, expected] of [
  ['<w:position w:val="6"/>', "", "", 1],
  ['<w:position w:val="6"/>', '<w:position w:val="0"/>', "", 1],
  ['<w:position w:val="-6"/>', "", "", 2],
  ['<w:vertAlign w:val="subscript"/>', '<w:position w:val="6"/>', "", 1],
  ['<w:position w:val="6"/>', '<w:vertAlign w:val="subscript"/>', "", 2],
  ['<w:position w:val="6"/>', '<w:vertAlign w:val="baseline"/>', "", 3],
  ['<w:position w:val="6"/>', '<w:position w:val="-6"/>', "", 2],
  ['<w:position w:val="6"/>', "", '<w:vertAlign w:val="baseline"/>', 3],
  ['<w:position w:val="6"/>', "", '<w:position w:val="0"/>', 1],
  ['<w:position w:val="0"/>', "", "", 0]
] as const) it(`resolves character position chain ${parent} / ${child} / ${direct}`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:sz w:val="36"/>${direct}</w:rPr><w:t>Mixed Case</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Parent"><w:name w:val="Parent"/><w:rPr>${parent}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Parent"/><w:rPr>${child}</w:rPr></w:style></w:styles>`)
  });
  assert.deepEqual(await resolve(input, "word/document.xml"), [{script: expected, size: 18}]);
});

it("keeps direct fixed offsets at full size over character-style scripts, while zero inherits", async () => {
  const cases = [["A", "", undefined], ["B", '<w:position w:val="6"/>', "25% 100%"],
    ["C", '<w:position w:val="-6"/>', "-25% 100%"], ["D", '<w:position w:val="0"/>', "super 58%"], ["E", "", undefined]] as const;
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${"BCD".includes(text) ? '<w:rStyle w:val="Raised"/>' : ""}${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Raised"><w:name w:val="Raised"/><w:rPr><w:position w:val="6"/></w:rPr></w:style></w:styles>`)
  });
  const glyphs = PdfDocument.load(await convert(input, "pdf")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCDE");
  for (const [index, rise] of [0, 3.45, -3.45, 4.75, 0].entries()) {
    const glyph = glyphs[index]!;
    assert.equal(glyph.fontName, "LiberationSans");
    assert.equal(glyph.fontSize, index === 3 ? 7 : 12);
    assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY - rise) < 0.001);
  }
  const parts = readZipArchiveEntries(await convert(input, "odt"));
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true}))];
  for (const [text, , position] of cases) {
    const span = nodes.find(node => node.localName === "span" && textContent(node) === text && !node.children.some(child => child.localName === "span"));
    assert.ok(span, text);
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
    const properties = style?.children.find(node => node.localName === "text-properties");
    assert.ok(properties, text);
    assert.equal(attr(properties, "text-position"), position);
    assert.equal(attr(properties, "font-size"), "12pt");
  }
});
