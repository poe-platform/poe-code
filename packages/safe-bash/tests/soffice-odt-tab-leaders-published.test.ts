import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice preserves editable ODT dot leaders and an explicit reset", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Dots" style:family="paragraph"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="240pt" style:type="right" style:leader-style="dotted"/></style:tab-stops></style:paragraph-properties></style:style><style:style style:name="Reset" style:family="paragraph"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="240pt" style:type="right" style:leader-style="none" style:leader-text="."/></style:tab-stops></style:paragraph-properties></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Dots">First<text:tab/>12.34</text:p><text:p text:style-name="Reset">Reset<text:tab/>5.67</text:p><text:p text:style-name="Dots">Again<text:tab/>890.12</text:p></office:text></office:body></office:document-content>')
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const paragraphs = document.children.find(node => node.localName === "body")!.children.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(paragraph => {
      const stop = paragraph.children.find(node => node.localName === "pPr")!.children.find(node => node.localName === "tabs")!.children[0]!;
      return Object.fromEntries(stop.attributes.map(attr => [attr.localName, attr.value]));
    }), [{val: "right", pos: "4800", leader: "dot"}, {val: "right", pos: "4800"}, {val: "right", pos: "4800", leader: "dot"}]);
    assert.deepEqual(paragraphs.map(paragraph => paragraph.children.filter(node => node.localName === "r").flatMap(run => run.children).map(node => node.localName === "tab" ? "\t" : node.text).join("")), ["First\t12.34", "Reset\t5.67", "Again\t890.12"]);
  } finally {await fs.destroy();}
});
