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
for (const [position, alignment, offset, halfPoints] of [
  ["super 58%", "superscript", undefined, "48"], ["sub 58%", "subscript", undefined, "48"],
  ["25% 70%", undefined, "12", "34"], ["-25% 70%", undefined, "-12", "34"]
] as const) test(`bundled soffice preserves DOCX ${position} around a baseline reset`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="24pt" style:text-position="${position}"/></style:style><style:style style:name="Normal" style:family="text"><style:text-properties style:text-position="0% 100%"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P">A<text:span text:style-name="Normal">B</text:span>C</text:p></office:text></office:body></office:document-content>`
    )});
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const runs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
    const actual = runs.map(run => {
      const properties = run.children.find(node => node.localName === "rPr")!.children;
      const value = (name: string) => properties.find(node => node.localName === name)?.attributes.find(attr => attr.localName === "val")?.value;
      const text = run.children.find(node => node.localName === "t")!.text;
      assert.equal(value("sz"), text === "B" ? "48" : halfPoints);
      assert.equal(value("position"), text === "B" ? undefined : offset);
      return [text, value("vertAlign")];
    });
    assert.deepEqual(actual, [["A", alignment], ["B", "baseline"], ["C", alignment]]);
  } finally {await fs.destroy();}
});
