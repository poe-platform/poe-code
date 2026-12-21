import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice exports signed ODT right margins and zero resets", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles>' +
      [-12, 0, 72].map((right, i) => `<style:style style:name="P${i}" style:family="paragraph"><style:paragraph-properties fo:margin-left="18pt" fo:margin-right="${right}pt"/></style:style>`).join("") +
      '</office:automatic-styles><office:body><office:text>' +
      [0, 1, 2].map(i => `<text:p text:style-name="P${i}">Margin ${i}</text:p>`).join("") +
      '</office:text></office:body></office:document-content>'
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
    assert.deepEqual(paragraphs.map(p => p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "ind")?.attributes.find(a => a.localName === "right")?.value), ["-240", "0", "1440"]);
    assert.deepEqual(paragraphs.map(p => p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "ind")?.attributes.find(a => a.localName === "left")?.value), ["360", "360", "360"]);
  } finally {await fs.destroy();}
});
