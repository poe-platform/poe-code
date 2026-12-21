import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice preserves paragraph fill, legacy inheritance, and uncolored styles in DOCX", async () => {
  const fs = createMemoryFuseFileSystem(), encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({"content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="Black" style:family="paragraph"><style:paragraph-properties fo:background-color="#000000"/></style:style><style:style style:name="Inherited" style:family="paragraph" style:parent-style-name="Black"><style:paragraph-properties fo:background-color="transparent"/></style:style><style:style style:name="White" style:family="paragraph" style:parent-style-name="Black"><style:paragraph-properties fo:background-color="#FFFFFF"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Black">Black</text:p><text:p text:style-name="Inherited">Inherited</text:p><text:p text:style-name="White">White</text:p><text:p>Plain</text:p></office:text></office:body></office:document-content>')});
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const paragraphs = document.children.find(n => n.localName === "body")!.children.filter(n => n.localName === "p");
    assert.deepEqual(paragraphs.map(p => {
      const shading = p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "shd");
      if (!shading) return undefined;
      assert.equal(shading.attributes.find(a => a.localName === "val")?.value, "clear");
      return shading.attributes.find(a => a.localName === "fill")?.value;
    }), ["000000", "000000", "FFFFFF", undefined]);
    assert.deepEqual(paragraphs.map(p => p.children.filter(n => n.localName === "r").flatMap(r => r.children.filter(n => n.localName === "t").map(n => n.text)).join("")), ["Black", "Inherited", "White", "Plain"]);
    assert.ok(paragraphs.every(p => p.children.filter(n => n.localName === "r").every(r => !r.children.find(n => n.localName === "rPr")?.children.some(n => n.localName === "shd" || n.localName === "highlight"))));
  } finally {await fs.destroy();}
});
