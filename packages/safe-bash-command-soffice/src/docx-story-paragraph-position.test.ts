import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/docx-story-paragraph-position/wasm.json" with {type: "json"};

async function convert(input: Uint8Array, format: "pdf" | "odt", route: "file" | "command" = "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
    const context = {cwd: "/", signal: new AbortController().signal,
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs})
      : await createSofficeCommand().execute({...context, fs, command: "soffice", env: {},
        ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(input, original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  return node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1))
    : node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}


function property(nodes: XmlElement[], span: XmlElement, name: string): string | undefined {
  const ancestors = nodes.filter(node => ["p", "span"].includes(node.localName) && [...elements(node)].includes(span)).reverse();
  for (const ancestor of ancestors) {
    let style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(ancestor, "style-name"));
    while (style) {
      const properties = style.children.find(node => node.localName === "text-properties");
      const value = properties && attr(properties, name);
      if (value !== undefined) return value;
      const parent = attr(style, "parent-style-name");
      style = parent ? nodes.find(node => node.localName === "style" && attr(node, "name") === parent) : undefined;
    }
  }
}

// Original DOCX files and recorded LibreOffice WASM 24.8.8.0 measurements
// (@matbee/libreoffice-converter 2.7.2, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1).
// Equal 18pt paragraph/run sizes isolate inherited position from font-size resolution.
for (const sample of samples) for (const format of ["pdf", "odt"] as const)
it(`retains paragraph positioning in ${sample.story} ${format}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-paragraph-position/${sample.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, format, sample.story === "footer" ? "file" : "command");
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(glyph => glyph.unicode).join("");
    for (const span of sample.spans) {
      const start = text.indexOf(span.text);
      assert.ok(start >= 0, span.text);
      const glyph = glyphs[start]!;
      assert.ok(Math.abs(glyph.matrix[4] - span.origin[0]!) < 0.01, span.text + " x");
      assert.ok(Math.abs(792 - glyph.baselineY - span.origin[1]!) < 0.01,
        `${span.text} baseline: ${792 - glyph.baselineY}, expected ${span.origin[1]}`);
      for (const item of glyphs.slice(start, start + span.text.length)) {
        assert.equal(item.fontName, span.font);
        assert.ok(Math.abs(item.fontSize - span.size) < 0.001, span.text + " size");
      }
    }
  } else {
    const parts = readZipArchiveEntries(output);
    const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))]);
    for (const [label, position] of [["Mixed Case", -17], [" Normal", 17]] as const) {
      const span = nodes.find(node => node.localName === "span" && !node.children.some(child => child.localName === "span") && text(node) === label);
      assert.ok(span, label);
      const [offset, scale] = (property(nodes, span, "text-position") ?? "").split(" ");
      assert.equal(Math.round(Number.parseFloat(offset!)), position);
      assert.equal(scale, "100%");
      assert.equal(property(nodes, span, "font-size"), "18pt");
      assert.equal(property(nodes, span, "font-family"), "Arial");
    }
  }
});

for (const [child, direct, position] of [
  ["", "", -17],
  ['<w:position w:val="-12"/>', "", -33],
  ['<w:position w:val="0"/>', "", -17],
  ["", '<w:position w:val="0"/>', -17],
  ["", '<w:position w:val="6"/>', 17]
] as const) it(`preserves story position precedence: child ${child}, direct ${direct}`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns} xmlns:r="${rel}"><w:body><w:p>${run("Body", "")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="header" Type="${rel}/header" Target="header1.xml"/></Relationships>`,
    "word/header1.xml": `<w:hdr ${ns}><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("X", direct)}${run("Y", '<w:position w:val="6"/>')}</w:p></w:hdr>`,
    "word/styles.xml": `<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Parent"><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:position w:val="-6"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/><w:rPr>${child}</w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const parts = readZipArchiveEntries(await convert(input, "odt"));
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true}))];
  for (const [text, expected] of [["X", position], ["Y", 17]] as const) {
    const span = nodes.find(node => node.localName === "span" && node.content.some(part => part.kind === "text" && part.text.includes(text)));
    assert.ok(span, text);
    const [offset, scale] = (property(nodes, span, "text-position") ?? "").split(" ");
    assert.equal(Math.round(Number.parseFloat(offset!)), expected);
    assert.equal(scale, "100%");
  }
});
