import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const last of ["start", "justify"]) for (const format of ["docx", "rtf"]) test(`bundled soffice retains justified ODT paragraphs with ${last} final lines and left resets in ${format}`, async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Justify" style:family="paragraph"><style:paragraph-properties fo:text-align="justify" fo:text-align-last="${last}"/></style:style><style:style style:name="Left" style:family="paragraph"><style:paragraph-properties fo:text-align="left"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Justify">First</text:p><text:p text:style-name="Left">Reset</text:p><text:p text:style-name="Justify">Resume</text:p></office:text></office:body></office:document-content>`
  )});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", format, "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await readFuseFile(fs, `/input.${format}`);
    if (format === "docx") {
      const parts = readZipArchiveEntries(output);
      const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
      assert.deepEqual(nodes.filter(node => node.localName === "jc").map(node => node.attributes.find(attr => attr.localName === "val")?.value), [last === "justify" ? "distribute" : "both", "left", last === "justify" ? "distribute" : "both"]);
      assert.deepEqual(nodes.filter(node => node.localName === "t").map(node => node.text), ["First", "Reset", "Resume"]);
    } else {
      const rtf = new TextDecoder().decode(output);
      assert.deepEqual(rtf.match(/\\q[lrjcd]\b/g), [last === "justify" ? "\\qd" : "\\qj", "\\ql", last === "justify" ? "\\qd" : "\\qj"]);
      for (const text of ["First", "Reset", "Resume"]) assert.ok(rtf.includes(text));
    }
  } finally {await fs.destroy();}
});
