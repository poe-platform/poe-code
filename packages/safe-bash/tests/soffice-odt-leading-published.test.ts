import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

test("bundled soffice preserves added ODT leading and zero resets in DOCX", async () => {
  const fs = createMemoryFuseFileSystem(), encode = (text: string) => new TextEncoder().encode(text);
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:parent-style-name="Base"/><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties style:line-spacing="0pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">Body</text:p><text:p text:style-name="Reset">Reset</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-size="18pt" fo:font-family="Arial"/><style:paragraph-properties style:line-spacing="6pt"/></style:style><style:style style:name="Story" style:family="paragraph"><style:text-properties fo:font-size="11pt" fo:font-family="Courier New"/><style:paragraph-properties style:line-spacing="12pt"/></style:style></office:styles><office:master-styles><style:master-page style:name="Standard"><style:header><text:p text:style-name="Story">Header</text:p></style:header><style:footer><text:p text:style-name="Story">Footer</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    for (const [path, text, lines] of [["document", "BodyReset", [522, 402]], ["header1", "Header", [489]], ["footer1", "Footer", [489]]] as const) {
      const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(`word/${path}.xml`))))];
      assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), text);
      assert.deepEqual(nodes.filter(node => node.localName === "spacing").map(node => {
        assert.equal(node.attributes.find(attr => attr.localName === "lineRule")?.value, "atLeast");
        return Number(node.attributes.find(attr => attr.localName === "line")?.value);
      }), lines);
    }
  } finally {await fs.destroy();}
});
