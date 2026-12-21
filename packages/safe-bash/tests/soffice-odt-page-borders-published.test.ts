import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains ODT page borders without adding a second body inset", async () => {
  const fs = createMemoryFuseFileSystem();
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "content.xml": encode('<office:document-content><office:body><office:text><text:p>Page border</text:p></office:text></office:body></office:document-content>'),
    "styles.xml": encode('<office:document-styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="18pt" fo:border="1.5pt solid #D22B2B" fo:padding="32pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Page"/></office:master-styles></office:document-styles>')
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const section = document.children.find(n => n.localName === "body")!.children.find(n => n.localName === "sectPr")!;
    const borders = section.children.find(n => n.localName === "pgBorders");
    assert.deepEqual(Object.fromEntries(borders?.attributes.map(a => [a.localName, a.value]) ?? []), {display: "allPages", offsetFrom: "page"});
    assert.deepEqual(Object.fromEntries(borders!.children.map(edge => [edge.localName, Object.fromEntries(edge.attributes.map(a => [a.localName, a.value]))])), Object.fromEntries(["top", "left", "bottom", "right"].map(edge => [edge, {val: "single", sz: "12", color: "D22B2B", space: "18"}])));
    const margins = Object.fromEntries(section.children.find(n => n.localName === "pgMar")!.attributes.map(a => [a.localName, a.value]));
    assert.deepEqual([margins.top, margins.bottom, margins.left, margins.right], ["1030", "1030", "1030", "1030"]);
  } finally {await fs.destroy();}
});
