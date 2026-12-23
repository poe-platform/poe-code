import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const cases = [
  ["thick", '<w:u w:val="thick"/>', "bold", "single", "font-color"],
  ["single", '<w:u w:val="single"/>', "auto", "single", "font-color"],
  ["double", '<w:u w:val="double"/>', "auto", "double", "font-color"],
  ["off", '<w:u w:val="none"/>', undefined, undefined, undefined],
  ["inherited", '<w:rStyle w:val="Thick"/>', "bold", "single", "font-color"],
  ["reset", '<w:rStyle w:val="Thick"/><w:u w:val="none"/>', undefined, undefined, undefined],
  ["colored", '<w:u w:val="thick" w:color="ff0000"/>', "bold", "single", "#ff0000"]
] as const;

// Recorded LibreOffice WASM 2.7.2: thick story text uses solid/single/bold.
for (const story of ["header", "footer"] as const)
for (const font of ["Arial", "Times New Roman", "Courier New"])
it(`retains thick underline and controls in ${font} ${story} text`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const tag = story === "header" ? "hdr" : "ftr";
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${story}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}" Target="story.xml"/></Relationships>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Thick"><w:rPr><w:u w:val="thick"/></w:rPr></w:style></w:styles>`),
    "word/story.xml": encode(`<w:${tag} ${ns}>${cases.map(([name, properties]) => `<w:p><w:r><w:rPr>${properties}<w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/><w:color w:val="123456"/></w:rPr><w:t>${name}</w:t></w:r></w:p>`).join("")}</w:${tag}>`)
  });
  const saved = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), saved);
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml"))))];
  const spans = [...elements(nodes.find(node => node.localName === story)!)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span"));
  assert.equal(spans.length, cases.length);
  for (const [index, span] of spans.entries()) {
    const [name, , width, type, color] = cases[index]!;
    assert.equal(span.text, name);
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "text-underline-style"), width ? "solid" : "none", name);
    assert.equal(attr(properties, "text-underline-width"), width, name);
    assert.equal(attr(properties, "text-underline-type"), type, name);
    assert.equal(attr(properties, "text-underline-color"), color, name);
    assert.equal(attr(properties, "font-family"), font);
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "color"), "#123456");
  }
});
