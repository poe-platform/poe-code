import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-unnamed-style-font/recorded.json" with {type: "json"};
import defaultCharacters from "./fixtures/docx-default-character-font/recorded.json" with {type: "json"};

const fixture = async (id: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-unnamed-style-font/${id}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async", format = "pdf") {
  const original = input.slice(), options = args.map(value => value === "pdf" ? format : value);
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(options, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get(`/output/input.${format}`)!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const read = fs.read.bind(fs), write = fs.write!.bind(fs);
      fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
      fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
      let stderr = "";
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(options, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(options), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0, stderr);
      fs.read = read; fs.write = write;
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
      output = await readFuseFile(fs, `/output/input.${format}`);
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  return output;
}

function fonts(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => [glyph.unicode, glyph.fontName, glyph.fontSize]);
}
// Exact inputs and font selections recorded with @matbee/libreoffice-converter
// 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Glyph origins are a separate contract.
for (const route of ["command", "sync"] as const) for (const sample of recorded)
it(`matches recorded unnamed-style fonts ${sample.id} (${route})`, async () => {
  assert.deepEqual(fonts(await convert(await fixture(sample.id), route)),
    sample.spans.flatMap(({text, font, size}) => [...text].map(char => [char, font, size])));
});
for (const route of ["file", "async"] as const) for (const id of ["CourierNew-empty", "TimesNewRoman-single-named"])
it(`preserves font eligibility through ${route}: ${id}`, async () => {
  const sample = recorded.find(row => row.id === id)!;
  assert.deepEqual(fonts(await convert(await fixture(id), route)),
    sample.spans.flatMap(({text, font, size}) => [...text].map(char => [char, font, size])));
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const face = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
const style = (id: string, name: string, properties: string, parent = "", attributes = 'w:type="character"') => `<w:style ${attributes} w:styleId="${id}">${name}${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function document(styles: string, direct = '<w:rStyle w:val="Child"/>', paragraph = "") {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${face("Arial")}<w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:rPr>${direct}</w:rPr><w:t>Mix Ab12</w:t></w:r></w:p></w:body></w:document>`)
  });
}
for (const route of ["command", "sync"] as const) {
  for (const name of ["", '<w:name/>', '<w:name w:val=""/>']) {
    it(`stops font inheritance at an unnamed parent ${name} (${route})`, async () => {
      const styles = style("Grandparent", '<w:name w:val="Grandparent"/>', face("Times New Roman"))
        + style("Parent", name, face("Courier New"), "Grandparent") + style("Child", '<w:name w:val="Child"/>', "", "Parent");
      assert.deepEqual(fonts(await convert(document(styles), route)), [..."Mix Ab12"].map(char => [char, "LiberationSans", 12]));
    });
    it(`ignores unnamed default character fonts ${name} (${route})`, async () => {
      const styles = style("Child", name, face("Courier New"), "", 'w:type="character" w:default="1"');
      assert.deepEqual(fonts(await convert(document(styles, ""), route)), [..."Mix Ab12"].map(char => [char, "LiberationSans", 12]));
    });
    it(`retains direct Times over unnamed Courier ${name} (${route})`, async () => {
      assert.deepEqual(fonts(await convert(document(style("Child", name, face("Courier New")), '<w:rStyle w:val="Child"/>' + face("Times New Roman")), route)),
        [..."Mix Ab12"].map(char => [char, "LiberationSerif", 12]));
    });
  }
  for (const name of [" ", "名字 &amp; Style", "é".repeat(8193), "&#" + "0".repeat(16384) + "65;"])
  it(`accepts nonempty character font names without trimming or capping ${name.length} (${route})`, async () => {
    assert.deepEqual(fonts(await convert(document(style("Child", `<w:name w:val="${name}"/>`, face("Courier New"))), route)),
      [..."Mix Ab12"].map(char => [char, "LiberationMono", 12]));
  });
  it(`retains unnamed paragraph fonts (${route})`, async () => {
    assert.deepEqual(fonts(await convert(document(style("Paragraph", "", face("Times New Roman"), "", 'w:type="paragraph"'), "", '<w:pStyle w:val="Paragraph"/>'), route)),
      [..."Mix Ab12"].map(char => [char, "LiberationSerif", 12]));
  });
  it(`preserves unnamed font style XML in editable DOCX (${route})`, async () => {
    const input = await fixture("CourierNew-empty");
    assert.deepEqual(readZipArchiveEntries(await convert(input, route, "docx")), readZipArchiveEntries(input));
  });
}

for (const route of ["command", "sync"] as const) {
  // Same recorded WASM runtime as the unnamed-style cases above. A character
  // default is metadata; its font applies only through an explicit rStyle.
  for (const sample of defaultCharacters) it(`matches recorded default-character fonts ${sample.id} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-default-character-font/${sample.id}.docx`, import.meta.url)));
    assert.deepEqual(fonts(await convert(input, route)),
      sample.spans.flatMap(({text, font, size}) => [...text].map(char => [char, font, size])));
  });
  for (const [name, direct, paragraph, expected] of [
    ["paragraph default", "", "", "LiberationSerif"],
    ["explicit inherited character", '<w:rStyle w:val="Child"/>', "", "LiberationMono"],
    ["selected paragraph", "", '<w:pStyle w:val="Selected"/>', "LiberationSans"],
    ["direct font", face("Arial"), "", "LiberationSans"],
    ["direct font over explicit character", '<w:rStyle w:val="Default"/>' + face("Arial"), "", "LiberationSans"]
  ]) it(`preserves ${name} with a character default (${route})`, async () => {
    const styles = style("Default", '<w:name w:val="Default"/>', face("Courier New"), "", 'w:type="character" w:default="1"')
      + style("Child", '<w:name w:val="Child"/>', "", "Default")
      + style("Normal", '<w:name w:val="Normal"/>', face("Times New Roman"), "", 'w:type="paragraph" w:default="1"')
      + style("Selected", '<w:name w:val="Selected"/>', face("Arial"), "", 'w:type="paragraph"');
    assert.deepEqual(fonts(await convert(document(styles, direct, paragraph), route)),
      [..."Mix Ab12"].map(char => [char, expected, 12]));
  });
  it(`preserves named character default XML in editable DOCX (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/docx-default-character-font/CourierNew-char-default.docx", import.meta.url)));
    assert.deepEqual(readZipArchiveEntries(await convert(input, route, "docx")), readZipArchiveEntries(input));
  });
  it(`does not inherit through an unnamed child (${route})`, async () => {
    const styles = style("Parent", '<w:name w:val="Parent"/>', face("Times New Roman")) + style("Child", "", "", "Parent");
    assert.deepEqual(fonts(await convert(document(styles), route)), [..."Mix Ab12"].map(char => [char, "LiberationSans", 12]));
  });
  it(`does not resolve an ignored unnamed style's theme (${route})`, async () => {
    const styles = style("Child", "", '<w:rFonts w:asciiTheme="majorAscii" w:hAnsiTheme="majorHAnsi"/>');
    assert.deepEqual(fonts(await convert(document(styles), route)), [..."Mix Ab12"].map(char => [char, "LiberationSans", 12]));
  });
}
for (const route of ["file", "async"] as const) it(`ignores an unbound named character default through ${route}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-default-character-font/CourierNew-char-default.docx", import.meta.url)));
  assert.deepEqual(fonts(await convert(input, route)), [..."Mix Ab12"].map(char => [char, "LiberationSans", 12]));
});
it("retains the unnamed editable ODT font and its run binding", async () => {
  const parts = readZipArchiveEntries(await convert(await fixture("CourierNew-empty"), "command", "odt"));
  const styles = parseXml(new TextDecoder().decode(parts.get("styles.xml"))).children.find(node => node.localName === "styles")!;
  const common = styles.children.find(node => node.localName === "style" && node.attributes.some(attr => attr.localName === "display-name" && attr.value === ""))!;
  assert.ok(common);
  assert.equal(common.children.find(node => node.localName === "text-properties")?.attributes.find(attr => attr.localName === "font-family")?.value, "Courier New");
  const content = parseXml(new TextDecoder().decode(parts.get("content.xml")));
  const paragraph = content.children.find(node => node.localName === "body")!.children[0]!.children[0]!;
  assert.equal(paragraph.children[1]!.attributes.find(attr => attr.localName === "style-name")?.value, common.attributes.find(attr => attr.localName === "name")?.value);
});

function headerDocument(named: boolean) {
  const parts = Object.fromEntries(readZipArchiveEntries(document(style("Child", named ? '<w:name w:val="Child"/>' : "", face("Courier New")))));
  const encode = (text: string) => new TextEncoder().encode(text);
  parts["word/document.xml"] = encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr></w:body></w:document>`);
  parts["word/_rels/document.xml.rels"] = encode('<Relationships><Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>');
  parts["word/header1.xml"] = encode(`<w:hdr ${ns}><w:p><w:r><w:rPr><w:rStyle w:val="Child"/></w:rPr><w:t>Header</w:t></w:r></w:p></w:hdr>`);
  return createStoredZipArchive(parts);
}
for (const route of ["command", "sync"] as const) it(`ignores unnamed header fonts only in PDF (${route})`, async () => {
  const glyphs = fonts(await convert(headerDocument(false), route));
  assert.equal(glyphs.map(glyph => glyph[0]).join(""), route === "command" ? "HeaderBody" : "BodyHeader");
  assert.ok(glyphs.every(glyph => glyph[1] === "LiberationSans" && glyph[2] === 12));
  const named = fonts(await convert(headerDocument(true), route));
  assert.equal(named.filter(glyph => glyph[1] === "LiberationMono").map(glyph => glyph[0]).join(""), "Header");
});
it("preserves editable DOC header fonts from unnamed styles", async () => {
  assert.deepEqual(await convert(headerDocument(false), "sync", "doc"), await convert(headerDocument(true), "sync", "doc"));
});
