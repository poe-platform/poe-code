import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice capitalizes word initials across ODT nested resets", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Capitalize" style:family="paragraph"><style:text-properties fo:text-transform="capitalize" fo:font-size="18pt"/></style:style><style:style style:name="Regular" style:family="text"><style:text-properties fo:text-transform="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Capitalize"><text:span>ab<text:span text:style-name="Regular">cd efg</text:span> hij</text:span></text:p></office:text></office:body></office:document-content>'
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
    const runs = body.children.find(node => node.localName === "p")!.children.filter(node => node.localName === "r");
    assert.deepEqual(runs.map(run => {
      const properties = run.children.find(node => node.localName === "rPr")!.children;
      assert.equal(properties.find(node => node.localName === "caps")?.attributes.find(attr => attr.localName === "val")?.value, "0");
      assert.equal(properties.find(node => node.localName === "sz")?.attributes.find(attr => attr.localName === "val")?.value, "36");
      return run.children.find(node => node.localName === "t")?.text;
    }), ["Ab", "cd efg", " Hij"]);
  } finally {await fs.destroy();}
});
