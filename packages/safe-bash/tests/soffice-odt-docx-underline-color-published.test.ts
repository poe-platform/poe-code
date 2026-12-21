import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains ODT underline colors and automatic-color resets", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Double" style:family="paragraph"><style:text-properties style:text-underline-style="solid" style:text-underline-type="double" style:text-underline-width="auto" style:text-underline-color="#D22B2B" fo:color="#3466A3"/></style:style><style:style style:name="Auto" style:family="text"><style:text-properties style:text-underline-style="solid" style:text-underline-type="double" style:text-underline-width="auto" style:text-underline-color="font-color"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-style="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Double"><text:span>A<text:span text:style-name="Auto">B</text:span><text:span text:style-name="Off">C</text:span>D</text:span></text:p></office:text></office:body></office:document-content>'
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
      const properties = run.children.find(node => node.localName === "rPr")?.children;
      const underline = properties?.find(node => node.localName === "u");
      return [run.children.find(node => node.localName === "t")?.text,
        underline?.attributes.find(attr => attr.localName === "val")?.value,
        underline?.attributes.find(attr => attr.localName === "color")?.value,
        properties?.find(node => node.localName === "color")?.attributes.find(attr => attr.localName === "val")?.value];
    }), [["A", "double", "D22B2B", "3466A3"], ["B", "double", undefined, "3466A3"], ["C", "none", undefined, "3466A3"], ["D", "double", "D22B2B", "3466A3"]]);
  } finally {await fs.destroy();}
});
