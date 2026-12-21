import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice retains ODT character background colors and transparent resets", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Shaded" style:family="paragraph"><style:text-properties fo:background-color="#D22B2B" fo:color="#3466A3" fo:font-size="18pt"/></style:style><style:style style:name="Clear" style:family="text"><style:text-properties fo:background-color="transparent"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Shaded">A<text:span text:style-name="Clear">B</text:span>C</text:p><text:p>D</text:p></office:text></office:body></office:document-content>`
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
    assert.deepEqual(body.children.filter(node => node.localName === "p").map(paragraph => paragraph.children.filter(node => node.localName === "r").map(run => {
      const shading = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "shd");
      return [run.children.find(node => node.localName === "t")?.text,
        shading?.attributes.find(attr => attr.localName === "val")?.value,
        shading?.attributes.find(attr => attr.localName === "fill")?.value];
    })), [[["A", "clear", "D22B2B"], ["B", "clear", "auto"], ["C", "clear", "D22B2B"]], [["D", undefined, undefined]]]);
  } finally {await fs.destroy();}
});
