import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice exports a visible DOCX document background", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({
    "styles.xml": new TextEncoder().encode('<office:document-styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:background-color="#fff2cc"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>'),
    "content.xml": new TextEncoder().encode('<office:document-content><office:body><office:text><text:p>Yellow page</text:p></office:text></office:body></office:document-content>')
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
    assert.deepEqual(document.children.map(node => node.localName), ["background", "body"]);
    assert.equal(document.children[0]!.attributes.find(attr => attr.localName === "color")!.value, "FFF2CC");
    const settings = parseXml(new TextDecoder().decode(parts.get("word/settings.xml")));
    assert.ok(settings.children.some(node => node.localName === "displayBackgroundShape"));
    assert.ok(settings.children.some(node => node.localName === "defaultTabStop"));
  } finally {await fs.destroy();}
});
