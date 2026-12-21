import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice preserves heavy dotted underlines around regular-width and off spans", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:automatic-styles><style:style style:name="Heavy" style:family="paragraph"><style:text-properties style:text-underline-style="dotted" style:text-underline-type="single" style:text-underline-width="bold"/></style:style><style:style style:name="Regular" style:family="text"><style:text-properties style:text-underline-style="dotted" style:text-underline-width="auto"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-style="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Heavy">A<text:span text:style-name="Regular">B</text:span>C<text:span text:style-name="Off">D</text:span>E</text:p></office:text></office:body></office:document-content>'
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
    assert.deepEqual(runs.map(run => [run.children.find(node => node.localName === "t")?.text,
      run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "u")?.attributes.find(attr => attr.localName === "val")?.value]),
    [["A", "dottedHeavy"], ["B", "dotted"], ["C", "dottedHeavy"], ["D", "none"], ["E", "dottedHeavy"]]);
    for (const run of runs) assert.ok(!run.children.find(node => node.localName === "rPr")?.children.some(node => node.localName === "b"));
  } finally {await fs.destroy();}
});
