import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function leftMargins(xml: Uint8Array) {
  return [...elements(parseXml(new TextDecoder().decode(xml)))].filter(n => n.localName === "p").map(p =>
    p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "ind")?.attributes.find(a => a.localName === "left")?.value ?? "0");
}
async function rtfMargins(bytes: Uint8Array) {
  const margins: number[] = [];
  let left = 0;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "pard") left = 0;
    if (token.name === "li") left = token.parameter!;
    if (token.name === "par") margins.push(left);
  }
  return margins;
}
async function convert(input: Uint8Array, format: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", format, "/input.odt"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2: left 36/-12pt -> 720/-240twips;
// explicit-zero child resets only the middle paragraph. All three fonts agree.
for (const font of ["Arial", "Times New Roman", "Courier New"]) {
  for (const origin of ["direct", "inherited", "default"]) {
    for (const left of [36, -12, 0]) it(`exports ${font} ${origin} left ${left}pt to DOCX and RTF`, async () => {
      const property = `<style:paragraph-properties fo:margin-left="${left}pt"/>`;
      const input = createStoredZipArchive({
        "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${origin === "default" ? `<style:default-style style:family="paragraph">${property}</style:default-style>` : ""}<style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${font}" fo:font-size="18pt" fo:color="#3466A3"/>${origin === "inherited" ? property : ""}</style:style></office:styles></office:document-styles>`),
        "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Target" style:family="paragraph" style:parent-style-name="Base">${origin === "direct" ? property : ""}</style:style><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:margin-left="0pt"/></style:style></office:automatic-styles><office:body><office:text>${["Target", "Reset", "Target"].map((style, i) => `<text:p text:style-name="${style}">Marker ${i}<text:line-break/>Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma.</text:p>`).join("")}</office:text></office:body></office:document-content>`)
      });
      const parts = readZipArchiveEntries(await convert(input, "docx"));
      const xml = parts.get("word/document.xml")!;
      assert.deepEqual(leftMargins(xml), [left * 20, 0, left * 20].map(String));
      const nodes = [...elements(parseXml(new TextDecoder().decode(xml)))];
      assert.equal(nodes.filter(n => n.localName === "br").length, 3);
      assert.ok(nodes.filter(n => n.localName === "rFonts").every(n => n.attributes.some(a => a.localName === "ascii" && a.value === font)));
      assert.deepEqual(await rtfMargins(await convert(input, "rtf")), [left * 20, 0, left * 20]);
    });
  }
}

// Recorded story controls: every line moves by the signed left margin;
// plain and explicit-zero inherited resets retain the 54pt page margin.
for (const [left, reset] of [[24, false], [-24, false], [48, false], [-48, false], [24, true], [0, false]] as const) {
  it(`retains header/footer left ${left}pt${reset ? " reset" : ""} in PDF, DOCX and RTF`, async () => {
    const storyText = "Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo Lima Mike November Oscar Papa Quebec Romeo Sierra Tango Uniform Victor Whiskey Xray Yankee Zulu. ".repeat(2);
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>BODY</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-left="${left}pt"/><style:text-properties fo:font-family="Arial" fo:font-size="11pt"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base">${reset ? '<style:paragraph-properties fo:margin-left="0pt"/>' : ""}</style:style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="54pt" fo:margin-right="54pt" fo:margin-top="54pt" fo:margin-bottom="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page">${["header", "footer"].map(kind => `<style:${kind}><text:p text:style-name="Child">${storyText}</text:p></style:${kind}>`).join("")}</style:master-page></office:master-styles></office:document-styles>`)
    });
    const expected = reset ? 0 : left;
    const parts = readZipArchiveEntries(await convert(input, "docx"));
    for (const kind of ["header", "footer"]) assert.deepEqual(leftMargins(parts.get(`word/${kind}1.xml`)!), [String(expected * 20)]);
    assert.deepEqual(await rtfMargins(await convert(input, "rtf")), [expected * 20, expected * 20, 0]);
    const pdf = PdfDocument.load(await convert(input, "pdf"));
    const lines = pdf.extractPages()[0]!.blocks.flatMap(block => block.lines).filter(line => line.text !== "BODY");
    assert.ok(lines.length >= 6, "both stories wrap naturally");
    for (const line of lines) assert.ok(Math.abs(line.bbox[0] - (54 + expected)) < 0.15, `${line.text}: ${line.bbox[0]}`);
  });
}
