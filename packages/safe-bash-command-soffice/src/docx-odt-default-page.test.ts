import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const section = (landscape: boolean, left: number, top: number) => `<w:sectPr><w:pgSz w:w="${(landscape ? 792 : 612) * 20}" w:h="${(landscape ? 612 : 792) * 20}" w:orient="${landscape ? "landscape" : "portrait"}"/><w:pgMar w:left="${left * 20}" w:top="${top * 20}" w:right="1440" w:bottom="1440"/></w:sectPr>`;
async function convert(body: string) {
  const source = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, original);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = (part: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(part))))];
  const content = nodes("content.xml"), styles = nodes("styles.xml");
  return {content, styles, masters: styles.filter(node => node.localName === "master-page")};
}

// Recorded LibreOffice WASM 2.7.2 imports use Standard when the first
// paragraph is deleted and the remaining paragraphs have no master assignment.
// A differently named first master does not replace that built-in default.
for (const landscape of [false, true]) for (const [left, top] of [[72, 54], [108, 90]] as const) {
  it(`exports the default page identity for ${landscape ? "landscape" : "portrait"} with ${left}/${top}pt margins`, async () => {
    const body = paragraph("Page 1") + paragraph("Page 2", "<w:pageBreakBefore/>") + paragraph("Page 3", "<w:pageBreakBefore/>");
    const {content, styles, masters} = await convert(body + section(landscape, left, top));
    assert.deepEqual(masters.map(master => attr(master, "name")), ["Standard"]);
    const layout = styles.find(node => node.localName === "page-layout" && attr(node, "name") === attr(masters[0]!, "page-layout-name"))!;
    const properties = layout.children.find(node => node.localName === "page-layout-properties")!;
    for (const [name, value] of Object.entries({"page-width": landscape ? 792 : 612, "page-height": landscape ? 612 : 792, "margin-left": left, "margin-top": top, "margin-right": 72, "margin-bottom": 72})) assert.equal(attr(properties, name), `${value}pt`);
    assert.equal(attr(properties, "print-orientation"), landscape ? "landscape" : "portrait");
    const paragraphs = content.find(node => node.localName === "body")!.children[0]!.children;
    assert.equal(paragraphs.length, 3);
    assert.deepEqual(paragraphs.map(paragraph => {
      const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
      return attr(style, "master-page-name");
    }), ["Standard", undefined, undefined]);
  });
}

it("keeps later page masters distinct from the document default", async () => {
  const {content, masters} = await convert(paragraph("First", section(false, 72, 54)) + paragraph("Landscape") + paragraph("Still landscape", section(true, 108, 90)) + paragraph("Portrait again") + section(false, 72, 54));
  assert.equal(masters.length, 3);
  const names = masters.map(master => attr(master, "name"));
  assert.equal(names[0], "Standard");
  assert.equal(new Set(names).size, 3);
  const paragraphs = content.find(node => node.localName === "body")!.children[0]!.children;
  assert.deepEqual(paragraphs.map(paragraph => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    return attr(style, "master-page-name");
  }), [names[0], names[1], undefined, names[2]]);
});
