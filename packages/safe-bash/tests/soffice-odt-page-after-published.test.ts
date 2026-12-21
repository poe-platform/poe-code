import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice preserves ODT after-page breaks and explicit resets", async () => {
  const fs = createMemoryFuseFileSystem(), encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "styles.xml": encode('<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties fo:break-after="page"/></style:default-style></office:styles></office:document-styles>'),
    "content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="Reset" style:family="paragraph"><style:paragraph-properties fo:break-before="auto"/></style:style></office:automatic-styles><office:body><office:text><text:p>First</text:p><text:p text:style-name="Reset">Reset</text:p><text:p>Resume</text:p><text:p text:style-name="Reset">Final</text:p></office:text></office:body></office:document-content>')
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const paragraphs = document.children.find(n => n.localName === "body")!.children.filter(n => n.localName === "p");
    assert.deepEqual(paragraphs.map(p => p.children.filter(n => n.localName === "r").flatMap(r => r.children.filter(n => n.localName === "t").map(n => n.text)).join("")), ["First", "Reset", "Resume", "Final"]);
    assert.deepEqual(paragraphs.map(p => p.children.filter(n => n.localName === "r").flatMap(r => r.children.filter(n => n.localName === "br" && n.attributes.some(a => a.localName === "type" && a.value === "page"))).length), [1, 0, 1, 0]);
    assert.ok(paragraphs.every(p => !p.children.find(n => n.localName === "pPr")?.children.some(n => n.localName === "pageBreakBefore")));
  } finally {await fs.destroy();}
});
