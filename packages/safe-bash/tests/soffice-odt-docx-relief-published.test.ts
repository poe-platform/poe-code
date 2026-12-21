import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

for (const [relief, property] of [["embossed", "emboss"], ["engraved", "imprint"]]) test(`bundled soffice retains ${relief} ODT characters and nested resets`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Emboss" style:family="paragraph"><style:text-properties style:font-relief="${relief}" fo:font-size="18pt"/></style:style><style:style style:name="Regular" style:family="text"><style:text-properties style:font-relief="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Emboss"><text:span>A<text:span text:style-name="Regular">B</text:span>C</text:span></text:p><text:p>D</text:p></office:text></office:body></office:document-content>`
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
        properties.find(node => node.localName === property)?.attributes.find(attr => attr.localName === "val")?.value ?? (properties.some(node => node.localName === property) ? "on" : "absent")];
    })), [[["A", "on"], ["B", "0"], ["C", "on"]], [["D", "absent"]]]);
  } finally {await fs.destroy();}
});
