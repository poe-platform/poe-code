import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "../src/commands/soffice/index.js";

test("bundled soffice preserves automatic cell color beside fixed black", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Table"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Auto</w:t></w:r><w:r><w:rPr><w:color w:val="000000"/></w:rPr><w:t>Fixed</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="auto"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Table"><w:tcPr><w:shd w:val="clear" w:fill="00FFFF"/></w:tcPr></w:style></w:styles>')
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.odt"));
    const content = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
    const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
    function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
    const nodes = [...elements(content)], spans = nodes.filter(node => node.localName === "span");
    assert.deepEqual(spans.map(span => span.content.filter(part => part.kind === "text").map(part => part.text).join("")), ["Auto", "Fixed"]);
    assert.deepEqual(spans.map(span => {
      const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
      const properties = style.children.find(node => node.localName === "text-properties")!;
      return {automatic: attr(properties, "use-window-font-color"), color: attr(properties, "color")};
    }), [{automatic: "true", color: undefined}, {automatic: undefined, color: "#000000"}]);
  } finally {await fs.destroy();}
});
