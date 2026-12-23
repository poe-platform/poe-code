import assert from "node:assert/strict";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(root: XmlElement): Generator<XmlElement> { yield root; for (const child of root.children) yield* elements(child); }
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;

for (const variant of ["absent", "default", "first", "even"] as const) {
  for (const evenPages of [false, true]) for (const titlePage of [false, true]) for (const content of ["", "<w:p/>", "<w:p><w:r><w:t>FOOTER</w:t></w:r></w:p>"]) {
    it(`preserves ${variant} footer presence (title page ${titlePage}, even pages ${evenPages}) with ${content || "empty root"}`, async () => {
      const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
      const input = createStoredZipArchive({
        "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr>${variant === "absent" ? "" : `<w:footerReference w:type="${variant}" r:id="footer"/>`}${titlePage ? "<w:titlePg/>" : ""}<w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:footer="720"/></w:sectPr></w:body></w:document>`),
        "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="footer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/></Relationships>'),
        "word/footer.xml": encode(`<w:ftr xmlns:w="${namespace}">${content}</w:ftr>`),
        "word/settings.xml": encode(`<w:settings xmlns:w="${namespace}">${evenPages ? "<w:evenAndOddHeaders/>" : ""}</w:settings>`)
      });
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/source.docx", input);
      const result = await runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      const parts = readZipArchiveEntries(await readFuseFile(fs, "/source.odt"));
      const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
      const enabled = styles.filter(node => ["footer", "footer-first", "footer-left"].includes(node.localName) && attr(node, "display") !== "false");
      const active = variant !== "absent" && (variant !== "first" || titlePage) && (variant !== "even" || evenPages);
      // ODT enables footers for the whole page style. Empty variants must still
      // have a paragraph, or LibreOffice disables the authored default footer.
      assert.deepEqual(enabled.map(node => node.localName), active ? ["footer", ...(evenPages ? ["footer-left"] : []), ...(titlePage ? ["footer-first"] : [])] : []);
      for (const node of enabled) {
        assert.ok(node.children.some(child => child.localName === "p"));
        assert.equal([...elements(node)].some(child => child.text.includes("FOOTER")), content.includes("FOOTER") && node.localName === (variant === "default" ? "footer" : variant === "first" ? "footer-first" : "footer-left"));
      }
      if (variant === "absent") assert.equal(attr(styles.find(node => node.localName === "page-layout-properties")!, "margin-bottom"), "72pt");
    });
  }
}

it(`keeps the footer-free five-line page geometry and source bytes (command)`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({length: 5}, (_, index) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Line ${index + 1}</w:t></w:r></w:p>`).join("")}<w:sectPr><w:pgSz w:w="8640" w:h="2880"/><w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/footer-free.docx", input);
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/footer-free.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/footer-free.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["footer-free.docx", "output"]);
  const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/footer-free.odt"));
  const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml"))))];
  assert.ok(styles.filter(node => ["header", "footer", "footer-first", "footer-left"].includes(node.localName)).every(node => attr(node, "display") === "false" && node.children.length === 0));
  const layout = styles.find(node => node.localName === "page-layout-properties")!;
  for (const [name, value] of Object.entries({"page-width": "432pt", "page-height": "144pt", "margin-top": "36pt", "margin-bottom": "36pt", "margin-left": "36pt", "margin-right": "36pt"})) assert.equal(attr(layout, name), value);
  const content = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml"))))];
  const paragraphs = content.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, 5);
  for (const [index, paragraph] of paragraphs.entries()) {
    assert.equal([...elements(paragraph)].map(node => node.text).join(""), `Line${index + 1}`);
    assert.equal([...elements(paragraph)].filter(node => node.localName === "s").length, 1);
    const style = content.find(node => attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    assert.equal(attr(properties, "line-height"), "12pt");
    assert.equal(attr(properties, "margin-top"), "0pt");
    assert.equal(attr(properties, "margin-bottom"), "0pt");
    const spans = [...elements(paragraph)].filter(node => node.localName === "span");
    assert.equal(spans.length, 1);
    const spanStyle = content.find(node => node.localName === "style" && attr(node, "name") === attr(spans[0]!, "style-name"))!;
    const font = spanStyle.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(font, "font-size"), "12pt");
    assert.equal(attr(font, "font-family"), "Arial");
  }
});
