import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains equal-width ODT page columns in DOCX", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content><office:body><office:text><text:p>Page columns</text:p></office:text></office:body></office:document-content>'),
    "styles.xml": new TextEncoder().encode('<office:document-styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"><style:columns fo:column-count="3" fo:column-gap="18pt"/></style:page-layout-properties></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Page"/></office:master-styles></office:document-styles>')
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
    const columns = section.children.find(n => n.localName === "cols");
    assert.deepEqual(Object.fromEntries(columns?.attributes.map(a => [a.localName, a.value]) ?? []), {num: "3", space: "360", equalWidth: "true", sep: "false"});
  } finally {await fs.destroy();}
});
