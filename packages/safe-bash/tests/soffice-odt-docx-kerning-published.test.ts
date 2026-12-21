import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains ODT kerning switches and the disabled default", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Kerning" style:family="paragraph"><style:text-properties style:letter-kerning="true" fo:font-size="18pt"/></style:style><style:style style:name="Regular" style:family="text"><style:text-properties style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Kerning"><text:span>AV<text:span text:style-name="Regular">AT</text:span>AR</text:span></text:p><text:p>A B</text:p></office:text></office:body></office:document-content>'
    )});
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const body = document.children.find(node => node.localName === "body")!;
    const paragraphs = body.children.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(paragraph => paragraph.children.filter(node => node.localName === "r").map(run => {
      const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
      return [run.children.find(node => node.localName === "t")?.text,
        properties.find(node => node.localName === "kern")?.attributes.find(attr => attr.localName === "val")?.value];
    })), [[["AV", "2"], ["AT", "0"], ["AR", "2"]], [["A\u205fB", "0"]]]);
  } finally {await fs.destroy();}
});
