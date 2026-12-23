import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
async function convert(input: Uint8Array, format: "pdf" | "odt", command = false) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, `/input.${format}`, encode("previous"));
    const args = ["--headless", "--convert-to", format, "/input.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = command ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr})
      : await runSofficeFileCli(args, {filesystem: fs, stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", `input.${format}`]);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function positions(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "span").map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    return {position: attr(properties, "text-position"), size: attr(properties, "font-size")};
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8.0:
// the 18pt run retains a percentage resolved from its paragraph style's font.
for (const [size, percent, baseline] of [[12, -25, 202.05], [18, -17, 200.4], [24, -13, 199.55]] as const) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-paragraph-position/body-${size}.docx`, import.meta.url)));
  for (const format of ["pdf", "odt"] as const) it(`inherits ${size}pt paragraph escapement into an 18pt run (${format})`, async () => {
    const output = await convert(input, format, size === 12);
    if (format === "odt") {
      assert.deepEqual(positions(output), [{position: `${percent}% 100%`, size: "18pt"}]);
    } else {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "HeaderMixed Case");
      for (const glyph of glyphs.slice("Header".length)) {
        assert.equal(glyph.fontSize, 18);
        assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.001, `${792 - glyph.baselineY} != ${baseline}`);
      }
    }
  });
}

for (const source of ["parent", "child", "defaults", "implicit"] as const) it(`resolves inherited font from ${source} before run overrides`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:sz w:val="36"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${source === "defaults" ? '<w:sz w:val="48"/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Parent"><w:rPr>${source === "parent" ? '<w:sz w:val="48"/>' : source === "child" ? '<w:sz w:val="24"/>' : ""}</w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Effect"><w:basedOn w:val="Parent"/><w:rPr>${source === "child" ? '<w:sz w:val="48"/>' : ""}<w:position w:val="-6"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Effect"/><w:rPr><w:position w:val="0"/></w:rPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("Inherited")}${run("Zero", '<w:b/><w:position w:val="0"/>')}${run("Direct", '<w:position w:val="-6"/>')}${run("Raised", '<w:position w:val="6"/>')}</w:p></w:body></w:document>`)
  });
  const inherited = source === "implicit" ? "-30% 100%" : "-13% 100%";
  assert.deepEqual(positions(await convert(input, "odt")), [inherited, inherited, `${-300 / 18}% 100%`, `${300 / 18}% 100%`].map(position => ({position, size: "18pt"})));
});
