import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Recorded LibreOfficeDev 24.8.8.0 WASM, converter 2.7.2: paragraph-style
// position=6 imports as automatic superscript, not a fixed three-point rise.
// PDF origins below use top-down coordinates; direct position=0 is absent.
for (const [story, top, control] of [["body", 189.75, "Header"], ["body-zero", 189.75, "Header"], ["header", 27.75, "Body"], ["footer", 763.05, "Body"]] as const)
for (const format of ["pdf", "odt"] as const)
it(`retains paragraph-style superscript in ${story} ${format}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-paragraph-superscript/${story}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = story === "body-zero" ? await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout, stderr
    }) : await runSofficeFileCli(args, {filesystem: fs, stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), [`input.${format}`]);
    const output = await readFuseFile(fs, `/output/input.${format}`);
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const target = glyphs.filter(glyph => glyph.fontSize < 18);
      assert.equal(target.map(glyph => glyph.unicode).join(""), "Mixed Case");
      for (const glyph of target) {
        assert.ok(Math.abs(glyph.fontSize - 10.4) < 0.001, `size ${glyph.fontSize}`);
        assert.ok(Math.abs(792 - glyph.baselineY - top) < 0.01, `baseline ${glyph.baselineY}`);
      }
      assert.equal(glyphs.filter(glyph => glyph.fontSize === 18).map(glyph => glyph.unicode).join(""), control);
    } else {
      const entries = readZipArchiveEntries(output);
      const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(entries.get(name)), {retainContent: true}))]);
      const target = nodes.find(node => node.localName === "span" && text(node) === "Mixed Case");
      assert.ok(target);
      const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(target, "style-name"));
      const properties = style?.children.find(node => node.localName === "text-properties");
      assert.ok(properties);
      assert.equal(attr(properties, "text-position"), "super 58%");
      assert.equal(attr(properties, "font-size"), "18pt");
      assert.ok(nodes.some(node => node.localName === "span" && text(node) === control));
    }
  } finally {await fs.destroy();}
});

it("resolves positive paragraph positions before weaker basedOn styles and stronger run properties", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const cases = [
    ["Raised", "Inherited", "", "super 58%"],
    ["Child", "BasedOn", "", "super 58%"],
    ["Zero", "StyleZero", "", "super 58%"],
    ["Raised", "DirectZero", '<w:position w:val="0"/>', "super 58%"],
    ["Sub", "NearSub", "", "sub 58%"],
    ["Baseline", "NearBaseline", "", "0% 100%"],
    ["RaisedOverSub", "NearRaise", "", "super 58%"],
    ["Raised", "CharacterSub", '<w:rStyle w:val="Character"/>', "sub 58%"],
    ["Raised", "DirectSub", '<w:vertAlign w:val="subscript"/>', "sub 58%"],
    ["Raised", "DirectBaseline", '<w:vertAlign w:val="baseline"/>', "0% 100%"],
    ["Raised", "DirectDown", '<w:position w:val="-6"/>', "-25% 100%"],
    ["Raised", "DirectUp", '<w:position w:val="6"/>', "25% 100%"]
  ];
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${cases.map(([style, text, properties]) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="Raised"><w:name w:val="Raised"/><w:rPr><w:position w:val="6"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Raised"/></w:style>
      <w:style w:type="paragraph" w:styleId="Zero"><w:name w:val="Zero"/><w:basedOn w:val="Child"/><w:rPr><w:position w:val="0"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Sub"><w:name w:val="Sub"/><w:basedOn w:val="Raised"/><w:rPr><w:vertAlign w:val="subscript"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Baseline"><w:name w:val="Baseline"/><w:basedOn w:val="Raised"/><w:rPr><w:vertAlign w:val="baseline"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="RaisedOverSub"><w:name w:val="RaisedOverSub"/><w:basedOn w:val="Sub"/><w:rPr><w:position w:val="6"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Character"><w:name w:val="Character"/><w:rPr><w:position w:val="-6"/></w:rPr></w:style>
    </w:styles>`)
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const entries = readZipArchiveEntries(files.get("/input.odt")!);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const actual = nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
    const properties = style?.children.find(node => node.localName === "text-properties");
    assert.ok(properties);
    return [text(span), attr(properties, "text-position")];
  });
  assert.deepEqual(actual, cases.map(([, text, , position]) => [text, position]));
});
