import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
async function source(name: string | undefined, placement = "body") {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-odt-image-margins/zero.docx", import.meta.url))));
  let xml = decode(entries.get("word/document.xml")).replace('name="Picture 1"', `${name === undefined ? "" : `name="${name}"`} title="Separate title" descr="Separate &amp; description"`);
  const prefix = xml.slice(0, xml.indexOf("<w:body>"));
  const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
  const paragraph = `<w:p><w:r>${placement === "mixed" ? "<w:t>Inline</w:t>" : ""}${drawing}</w:r></w:p>`;
  if (placement === "mixed" || placement === "table") xml = prefix + `<w:body>${placement === "table" ? `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}<w:sectPr/></w:body></w:document>`;
  if (placement === "header") {
    entries.set("word/header1.xml", encode(prefix.replace("w:document", "w:hdr") + paragraph + "</w:hdr>"));
    entries.set("word/_rels/header1.xml.rels", entries.get("word/_rels/document.xml.rels")!);
    entries.set("word/_rels/document.xml.rels", encode(decode(entries.get("word/_rels/document.xml.rels")).replace("</Relationships>", '<Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>')));
    xml = prefix + '<w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr></w:body></w:document>';
  }
  entries.set("word/document.xml", encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
function inspect(output: Uint8Array, input: Uint8Array, expected: string, placement: string) {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get(placement === "header" ? "styles.xml" : "content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "name"), expected);
  assert.equal(attr(frame, "width"), "72pt");
  assert.equal(attr(frame, "height"), "36pt");
  assert.equal(frame.children.find(node => node.localName === "title")?.text, "Separate title");
  assert.equal(frame.children.find(node => node.localName === "desc")?.text, "Separate & description");
  const image = frame.children.find(node => node.localName === "image")!;
  assert.ok(attr(image, "href")!.startsWith("Pictures/"));
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
}
// Authored-name behavior recorded against LibreOffice WASM 2.7.2; no reference runtime in CI.
for (const [name, expected] of [["Team Logo", "Team Logo"], ["Příloha Ⅲ", "Příloha Ⅲ"], ["Blue &amp; Gold", "Blue & Gold"], ["&quot;Logo&quot; &lt;Ⅲ&gt;", '"Logo" <Ⅲ>'], ["Line&#9;One&#10;Two&#13;End", "Line\tOne\nTwo\rEnd"], ["", "Image1"], [undefined, "Image1"]] as const) {
  it(`preserves DOCX picture names in ODT: ${name ?? "absent"}`, async () => {
    const input = await source(name), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, input, expected, "body");
  });
}
for (const placement of ["mixed", "table", "header"]) it(`retains picture names in ${placement} content`, async () => {
  const input = await source("Team Logo", placement), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, "Team Logo", placement);
});
it("streams long escaped picture names through bounded storage writes", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const input = await source("Příloha &amp; Ⅲ ".repeat(3000)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, "Příloha & Ⅲ ".repeat(3000), "body");
});
