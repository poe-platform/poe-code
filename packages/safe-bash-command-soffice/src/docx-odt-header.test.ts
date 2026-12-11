import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(root: XmlElement): Generator<XmlElement> { yield root; for (const child of root.children) yield* elements(child); }
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;

for (const variant of ["absent", "default", "first", "even"] as const) {
  for (const titlePage of [false, true]) for (const content of ["", "<w:p/>", "<w:p><w:r><w:t>HEADER</w:t></w:r></w:p>"]) {
    it(`preserves ${variant} header presence (title page ${titlePage}) with ${content || "empty root"}`, async () => {
      const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
      const input = createStoredZipArchive({
        "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr>${variant === "absent" ? "" : `<w:headerReference w:type="${variant}" r:id="header"/>`}${titlePage ? "<w:titlePg/>" : ""}<w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720"/></w:sectPr></w:body></w:document>`),
        "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.xml"/></Relationships>'),
        "word/header.xml": encode(`<w:hdr xmlns:w="${namespace}">${content}</w:hdr>`),
        "word/settings.xml": encode(`<w:settings xmlns:w="${namespace}"><w:evenAndOddHeaders/></w:settings>`)
      });
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/source.docx", input);
      const result = await runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      const parts = readZipArchiveEntries(await readFuseFile(fs, "/source.odt"));
      const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
      const enabled = styles.filter(node => ["header", "header-first", "header-left"].includes(node.localName) && attr(node, "display") !== "false");
      assert.deepEqual(enabled.map(node => node.localName), (variant === "absent" || variant === "first" && !titlePage) ? [] : [variant === "default" ? "header" : variant === "first" ? "header-first" : "header-left"]);
      if (enabled.length && content.includes("HEADER")) assert.ok([...elements(enabled[0]!)].some(node => node.text.includes("HEADER")));
      if (variant === "absent") assert.equal(attr(styles.find(node => node.localName === "page-layout-properties")!, "margin-top"), "72pt");
    });
  }
}
