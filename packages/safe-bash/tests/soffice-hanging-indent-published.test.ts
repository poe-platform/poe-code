import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice preserves canonical hanging indentation and zero resets", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Hanging" style:family="paragraph"><style:paragraph-properties fo:text-indent="-18pt"/></style:style><style:style style:name="Zero" style:family="paragraph"><style:paragraph-properties fo:text-indent="0pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Hanging">First<text:line-break/>Continuation</text:p><text:p text:style-name="Zero">Reset</text:p><text:p text:style-name="Hanging">Resume</text:p></office:text></office:body></office:document-content>'
  )});
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const paragraphs = document.children.find(node => node.localName === "body")!.children.filter(node => node.localName === "p");
    const indents = paragraphs.map(paragraph => paragraph.children.find(node => node.localName === "pPr")?.children.find(node => node.localName === "ind")?.attributes);
    assert.deepEqual(indents.map(attributes => attributes?.find(attr => attr.localName === "hanging")?.value), ["360", undefined, "360"]);
    assert.deepEqual(indents.map(attributes => attributes?.find(attr => attr.localName === "firstLine")?.value), [undefined, "0", undefined]);
    assert.equal(paragraphs[0]!.children.filter(node => node.localName === "r").flatMap(node => node.children).filter(node => node.localName === "br").length, 1);
  } finally {await fs.destroy();}
});
