import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    return {document: parseXml(new TextDecoder().decode(parts.get("word/document.xml"))),
      numbering: parseXml(new TextDecoder().decode(parts.get("word/numbering.xml")))};
  } finally { await fs.destroy(); }
}
for (const [fixture, family, size] of [
  ["odt-numbered-list", "Arial", "22"],
  ["odt-docx-numbered-list-arial24", "Arial", "48"],
  ["odt-docx-numbered-list-times12", "Times New Roman", "24"]
]) it(`preserves ${family} ${Number(size) / 2} paragraph fonts for editable number labels`, async () => {
  const result = await convert(new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url))));
  const paragraphs = child(result.document, "body")!.children.filter(n => n.localName === "p");
  assert.equal(paragraphs.length, 2);
  for (const p of paragraphs) {
    const properties = child(p, "pPr");
    assert.ok(child(properties, "numPr"));
    const font = child(child(properties, "rPr"), "rFonts");
    assert.equal(attr(font, "ascii"), family);
    assert.equal(attr(font, "hAnsi"), family);
    assert.equal(attr(child(child(properties, "rPr"), "sz"), "val"), size);
  }
  assert.equal(child(child(result.numbering, "abstractNum"), "lvl")?.children.some(n => n.localName === "rPr"), false);
});
it("uses paragraph defaults and parent styles, not the first inline run, including empty list items", async () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const result = await convert(createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/>
      <style:style style:name="Inline" style:family="text"><style:text-properties fo:font-family="Courier New" fo:font-size="8pt"/></style:style>
      <text:list-style style:name="List"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."/></text:list-style>
      </office:automatic-styles><office:body><office:text><text:list text:style-name="List">
      <text:list-item><text:p text:style-name="Child"><text:span text:style-name="Inline">First</text:span></text:p></text:list-item>
      <text:list-item><text:p/></text:list-item></text:list></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
      <style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="11pt"/></style:default-style>
      <style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-family="Times New Roman" fo:font-size="24pt"/></style:style>
      </office:styles></office:document-styles>`)
  }));
  const paragraphs = child(result.document, "body")!.children.filter(n => n.localName === "p");
  assert.deepEqual(paragraphs.map(p => {
    const properties = child(child(p, "pPr"), "rPr");
    return [attr(child(properties, "rFonts"), "ascii"), attr(child(properties, "sz"), "val")];
  }), [["Times New Roman", "48"], ["Arial", "22"]]);
  assert.equal(attr(child(child(child(paragraphs[0], "r"), "rPr"), "rFonts"), "ascii"), "Courier New");
});
for (const named of [false, true]) it(`keeps ${named ? "named character style" : "direct list-level"} font overrides above paragraph fonts`, async () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const properties = '<style:text-properties fo:font-family="Courier New" fo:font-size="18pt"/>';
  const result = await convert(createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="Paragraph" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="24pt"/></style:style>
      <style:style style:name="Label" style:family="text">${properties}</style:style>
      <text:list-style style:name="List"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="." ${named ? 'text:style-name="Label"' : ""}>${named ? "" : properties}</text:list-level-style-number></text:list-style>
      </office:automatic-styles><office:body><office:text><text:list text:style-name="List"><text:list-item><text:p text:style-name="Paragraph">Item</text:p></text:list-item></text:list></office:text></office:body></office:document-content>`)
  }));
  const level = child(child(result.numbering, "abstractNum"), "lvl");
  assert.equal(attr(child(child(level, "rPr"), "rFonts"), "ascii"), "Courier New");
  assert.equal(attr(child(child(level, "rPr"), "sz"), "val"), "36");
  const paragraph = child(child(result.document, "body"), "p");
  assert.equal(attr(child(child(child(paragraph, "pPr"), "rPr"), "rFonts"), "ascii"), "Arial");
});
