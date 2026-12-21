import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains ODT small caps around an explicit off span", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="SmallCaps" style:family="paragraph"><style:text-properties fo:font-variant="small-caps" fo:font-size="18pt"/></style:style><style:style style:name="Regular" style:family="text"><style:text-properties fo:font-variant="normal"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="SmallCaps"><text:span>Abc <text:span text:style-name="Regular">dEf</text:span> GhI</text:span></text:p></office:text></office:body></office:document-content>'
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
      const smallCaps = properties.find(node => node.localName === "smallCaps");
      assert.equal(properties.find(node => node.localName === "sz")?.attributes.find(attr => attr.localName === "val")?.value, "36");
      return [run.children.find(node => node.localName === "t")?.text,
        smallCaps ? smallCaps.attributes.find(attr => attr.localName === "val")?.value ?? "1" : undefined];
    }), [["Abc ", "1"], ["dEf", "0"], [" GhI", "1"]]);
  } finally {await fs.destroy();}
});
