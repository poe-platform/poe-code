import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains a solid ODT cell fill and its transparent neighbor", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Fill" style:family="table-cell"><style:table-cell-properties fo:background-color="#123abc"/></style:style><style:style style:name="Clear" style:family="table-cell"><style:table-cell-properties fo:background-color="transparent"/></style:style></office:automatic-styles><office:body><office:text><table:table><table:table-row><table:table-cell table:style-name="Fill"><text:p>Color</text:p></table:table-cell><table:table-cell table:style-name="Clear"><text:p>Plain</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>')
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const cells = document.children.find(node => node.localName === "body")!.children.find(node => node.localName === "tbl")!.children.find(node => node.localName === "tr")!.children;
    assert.deepEqual(cells.map(cell => {
      const shading = cell.children.find(node => node.localName === "tcPr")?.children.find(node => node.localName === "shd");
      return shading ? Object.fromEntries(shading.attributes.map(attr => [attr.localName, attr.value])) : null;
    }), [{val: "clear", fill: "123ABC"}, null]);
    assert.deepEqual(cells.map(cell => cell.children.find(node => node.localName === "p")!.children.filter(node => node.localName === "r").flatMap(run => run.children).map(node => node.text).join("")), ["Color", "Plain"]);
  } finally {await fs.destroy();}
});
