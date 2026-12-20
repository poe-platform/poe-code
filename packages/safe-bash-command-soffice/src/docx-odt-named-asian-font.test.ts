import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Actual CJK-equipped WASM reopens recorded both the original and the edit of
// only Effect's Asian family (clearing its font-name-asian alias). The tests
// retain those inputs and compact face results; no live reference tool runs.
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-named-asian-font/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; sha256: string; originalCjkFonts: string[]; editedCjkFonts: string[]}[];
};
for (const row of recorded.cases) it(`keeps named Asian font editable: ${row.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-named-asian-font/${row.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].filter(node => node.localName === "style");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...common, ...content.filter(node => node.localName === "style")];
  const effect = common.find(node => attr(node, "display-name") === "Effect")!;
  const family = row.name.startsWith("sans") ? "Noto Sans CJK SC" : "Noto Serif CJK SC";
  const opposite = family === "Noto Sans CJK SC" ? "Noto Serif CJK SC" : "Noto Sans CJK SC";
  const direct = row.name.includes("direct-") ? row.name.endsWith("same") ? family : opposite : undefined;
  const properties = effect.children.find(node => node.localName === "text-properties");
  assert.ok(properties, "Effect must own its authored Asian family");
  assert.deepEqual(properties.attributes.map(a => [a.name, a.value]), [["style:font-family-asian", family]]);
  const child = common.find(node => attr(node, "display-name") === "Child");
  if (row.name.endsWith("child")) {
    assert.ok(child);
    assert.equal(attr(child, "parent-style-name"), attr(effect, "name"));
    assert.equal(child.children.length, 0, "the child must keep inheriting Effect");
  }
  const body = content.find(node => node.localName === "body")!;
  const value = row.name.includes("mixed") ? "ABC 中文 123" : "ABC XYZ 123";
  assert.equal(text(body), value + " Normal");
  const binding = [...elements(body)].find(node => node.localName === "span" && attr(node, "style-name") === attr(child ?? effect, "name"))!;
  assert.ok(binding);
  for (const span of [...elements(binding)].filter(node => node.localName === "span" && node !== binding)) {
    const style = styles.find(node => attr(node, "name") === attr(span, "style-name"))!;
    const run = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(run, "font-family-asian"), direct, "direct ownership must survive even when equal");
    assert.equal(attr(run, "font-family"), "Arial");
    assert.equal(attr(run, "font-family-complex"), "Arial");
    assert.equal(attr(run, "font-size"), "18pt");
  }
  function effective(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const own = style.children.find(node => node.localName === "text-properties");
    return own && attr(own, "font-family-asian") || effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  const families = () => [...elements(binding)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span =>
    effective(styles.find(style => attr(style, "name") === attr(span, "style-name"))) ?? effective(common.find(style => attr(style, "name") === attr(binding, "style-name"))));
  assert.deepEqual(families(), [direct ?? family]);
  const face = (name: string) => name === "Noto Sans CJK SC" ? "NotoSansCJKsc-Regular" : "NotoSerifCJKsc-Regular";
  assert.deepEqual(row.originalCjkFonts, row.name.includes("mixed") ? [face(direct ?? family)] : []);
  common[common.indexOf(effect)] = {...effect, children: [{...properties,
    attributes: properties.attributes.map(a => a.localName === "font-family-asian" ? {...a, value: opposite} : a)
  }]};
  assert.deepEqual(families(), [direct ?? opposite], "editing only Effect must reach inherited runs");
  assert.deepEqual(row.editedCjkFonts, row.name.includes("mixed") ? [face(direct ?? opposite)] : []);
});

for (const [name, parent, child, direct, family, automatic] of [
  ["parent theme over explicit", 'w:eastAsia="Noto Sans CJK SC" w:eastAsiaTheme="minorEastAsia"', "", "", "Noto Serif CJK SC", true],
  ["child theme over parent", 'w:eastAsia="Noto Sans CJK SC"', 'w:eastAsiaTheme="minorEastAsia"', "", "Noto Serif CJK SC", true],
  ["same direct theme", 'w:eastAsia="Noto Sans CJK SC"', "", 'w:eastAsiaTheme="majorEastAsia"', "Noto Sans CJK SC", true],
  ["opposite direct theme", 'w:eastAsia="Noto Sans CJK SC"', "", 'w:eastAsia="Noto Sans CJK SC" w:eastAsiaTheme="minorEastAsia"', "Noto Serif CJK SC", true],
  ["explicit child over theme", 'w:eastAsiaTheme="minorEastAsia"', 'w:eastAsia="Noto Sans CJK SC"', "", "Noto Sans CJK SC", false],
  ["escaped authored family", 'w:eastAsia="A&amp;B &quot;CJK&quot;"', "", "", 'A&B "CJK"', false]
] as const) it(`preserves named Asian font priorities: ${name}`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:rFonts w:ascii="Arial" w:cs="DejaVu Sans" ${direct}/></w:rPr><w:t>ABC 中文</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:eastAsia="en-US"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Effect"><w:rPr><w:rFonts ${parent}/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Effect"/>${child ? `<w:rPr><w:rFonts ${child}/></w:rPr>` : ""}</w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/theme/theme1.xml": encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:majorFont><a:ea typeface="Noto Sans CJK SC"/></a:majorFont><a:minorFont><a:ea typeface="Noto Serif CJK SC"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>')
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const span = content.find(node => node.localName === "span" && !node.children.some(child => child.localName === "span"))!;
  const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
  const properties = style.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-family-asian"), automatic ? family : undefined);
  assert.equal(attr(properties, "font-family"), "Arial");
  assert.equal(attr(properties, "font-family-complex"), "DejaVu Sans");
  assert.equal(text(span), "ABC 中文");
  const defaults = common.find(node => node.localName === "default-style")!.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(defaults, "font-family-asian"), "Noto Serif CJK SC");
  if (!automatic) {
    const owner = common.find(node => attr(node, "display-name") === (child ? "Child" : "Effect"))!;
    assert.equal(attr(owner.children[0]!, "font-family-asian"), family);
  }
});
