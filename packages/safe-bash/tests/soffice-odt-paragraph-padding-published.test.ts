import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice preserves ODT paragraph border padding and inherited zero resets in DOCX", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Border" style:family="paragraph"><style:paragraph-properties fo:border="1.5pt solid #D22B2B" fo:padding-top="2pt" fo:padding-right="4pt" fo:padding-bottom="6pt" fo:padding-left="8pt"/></style:style><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Border"><style:paragraph-properties fo:padding="0pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Border">First</text:p><text:p text:style-name="Reset">Reset</text:p><text:p text:style-name="Border">Resume</text:p></office:text></office:body></office:document-content>')});
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const paragraphs = document.children.find(n => n.localName === "body")!.children.filter(n => n.localName === "p");
    const active = Object.fromEntries([["top", "2"], ["left", "8"], ["bottom", "6"], ["right", "4"]].map(([edge, space]) => [edge, {val: "single", sz: "12", space, color: "D22B2B"}]));
    const reset = Object.fromEntries(["top", "left", "bottom", "right"].map(edge => [edge, {val: "single", sz: "12", space: "0", color: "D22B2B"}]));
    assert.deepEqual(paragraphs.map(p => Object.fromEntries((p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "pBdr")?.children ?? []).map(edge => [edge.localName, Object.fromEntries(edge.attributes.map(a => [a.localName, a.value]))]))), [active, reset, active]);
    assert.deepEqual(paragraphs.map(p => p.children.filter(n => n.localName === "r").flatMap(r => r.children.filter(n => n.localName === "t").map(n => n.text)).join("")), ["First", "Reset", "Resume"]);
  } finally {await fs.destroy();}
});
