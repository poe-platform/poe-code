import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

for (const paragraphs of [[], [""], ["Story Ab12"], ["", "Story Ab12"], ["Story Ab12", ""], ["", "Story Ab12", "", "Next", ""]]) {
  for (const properties of ["", '<w:b w:val="0"/><w:i w:val="0"/>']) {
    it(`exports only authored header/footer paragraphs ${JSON.stringify(paragraphs)} (disabled styling ${!!properties})`, async () => {
      const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
      const alignments = ["left", "center", "right"];
      const story = paragraphs.map((value, index) => `<w:p><w:pPr><w:jc w:val="${alignments[index % alignments.length]}"/></w:pPr>${value ? `<w:r><w:rPr>${properties}</w:rPr><w:t>${value}</w:t></w:r>` : ""}</w:p>`).join("");
      const input = createStoredZipArchive({
        "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
        "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
        "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
        "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
      });
      const original = input.slice(), files = new Map([["/source.docx", input]]);
      const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(input, original);
      const parts = readZipArchiveEntries(files.get("/source.odt")!);
      const styles = [...elements(parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true}))];
      const content = [...elements(parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true}))];
      for (const kind of ["header", "footer"]) {
        const output = styles.find(node => node.localName === kind);
        assert.ok(output);
        const actual = output.children.filter(node => node.localName === "p");
        assert.deepEqual(actual.map(text), paragraphs.length ? paragraphs : [""], kind);
        if (paragraphs.length) assert.deepEqual(actual.map(paragraph => {
          const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
          assert.ok(style);
          return attr(style.children.find(node => node.localName === "paragraph-properties")!, "text-align");
        }), paragraphs.map((_, index) => alignments[index % alignments.length]), kind);
      }
      assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body"]);
    });
  }
}
