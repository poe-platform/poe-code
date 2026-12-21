import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice ignores default custom tabs while retaining the interval and named stops", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({
    "styles.xml": new TextEncoder().encode('<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="36pt"><style:tab-stops><style:tab-stop style:position="240pt" style:type="right"/></style:tab-stops></style:paragraph-properties></style:default-style><style:style style:name="Named" style:family="paragraph"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="240pt" style:type="right" style:leader-style="dotted"/></style:tab-stops></style:paragraph-properties></style:style></office:styles></office:document-styles>'),
    "content.xml": new TextEncoder().encode('<office:document-content><office:body><office:text><text:p>Default<text:tab/>12.34</text:p><text:p text:style-name="Named">Named<text:tab/>5.67</text:p></office:text></office:body></office:document-content>')
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
    const paragraphs = document.children.find(node => node.localName === "body")!.children.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(paragraph => {
      const tabs = paragraph.children.find(node => node.localName === "pPr")?.children.find(node => node.localName === "tabs");
      return tabs?.children.map(stop => Object.fromEntries(stop.attributes.map(attr => [attr.localName, attr.value]))) ?? [];
    }), [[], [{val: "right", pos: "4800", leader: "dot"}]]);
    const settings = parseXml(new TextDecoder().decode(parts.get("word/settings.xml")));
    assert.equal(settings.children.find(node => node.localName === "defaultTabStop")!.attributes.find(attr => attr.localName === "val")!.value, "720");
    assert.deepEqual(paragraphs.map(paragraph => paragraph.children.filter(node => node.localName === "r").flatMap(run => run.children).map(node => node.localName === "tab" ? "\t" : node.text).join("")), ["Default\t12.34", "Named\t5.67"]);
  } finally {await fs.destroy();}
});
