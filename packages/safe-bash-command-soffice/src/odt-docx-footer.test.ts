import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(footer: string, body = '<text:p>BODY marker</text:p>', header = "", styles = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout">${header}${footer}</style:master-page></office:master-styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
function inspect(output: Uint8Array, body: string[], footer?: string[], header?: string[]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(new TextDecoder().decode(bytes));
  const xml = (name: string) => {
    assert.ok(parts.has(name), `Missing ${name}`);
    return parseXml(new TextDecoder().decode(parts.get(name)));
  };
  const paragraphs = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "p").map(node => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join(""));
  const root = xml("word/document.xml");
  assert.deepEqual(paragraphs(root), body, "body contains only body text");
  const section = [...elements(root)].find(node => node.localName === "sectPr")!;
  assert.ok(section);
  const relationships = parts.has("word/_rels/document.xml.rels") ? xml("word/_rels/document.xml.rels").children : [];
  for (const [kind, expected] of [["header", header], ["footer", footer]] as const) {
    const references = section.children.filter(node => node.localName === `${kind}Reference`);
    const relations = relationships.filter(node => attribute(node, "Type") === `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}`);
    const overrides = xml("[Content_Types].xml").children.filter(node => attribute(node, "ContentType") === `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`);
    if (expected === undefined) {
      assert.equal(references.length, 0);
      assert.equal(relations.length, 0);
      assert.equal(overrides.length, 0);
      assert.equal([...parts.keys()].some(name => name.startsWith(`word/${kind}`)), false);
      continue;
    }
    assert.equal(references.length, 1, `one default ${kind} reference`);
    assert.equal(attribute(references[0]!, "type"), "default");
    assert.equal(relations.length, 1);
    assert.equal(attribute(relations[0]!, "Id"), attribute(references[0]!, "id"));
    const path = `word/${attribute(relations[0]!, "Target")}`;
    assert.equal(overrides.length, 1);
    assert.equal(attribute(overrides[0]!, "PartName"), `/${path}`);
    const story = xml(path);
    assert.equal(story.localName, kind === "header" ? "hdr" : "ftr");
    assert.deepEqual(paragraphs(story), expected);
  }
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  await mkdirFusePath(fs, "/output");
  await writeFuseFile(fs, "/output/input.docx", encode("previous output"));
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return readFuseFile(fs, "/output/input.docx");
}
for (const route of ["command", "file"] as const) {
  it(`preserves the supplied ODT footer as a separate DOCX story (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-footer.odt", import.meta.url)));
    inspect(await convert(input, route), ["BODY marker"], ["FOOTER marker"]);
  });
  it(`references one footer for a multi-page body without duplicating it into body text (${route})`, async () => {
    const body = Array.from({length: 100}, (_, index) => `BODY paragraph ${index}`);
    const input = document('<style:footer><text:p>FOOTER marker</text:p></style:footer>', body.map(text => `<text:p>${text}</text:p>`).join(""));
    inspect(await convert(input, route), body, ["FOOTER marker"]);
  });
  it(`preserves footer paragraphs, entities and Unicode independently of the header (${route})`, async () => {
    const input = document('<style:footer><text:p>Footer &amp; &lt;é&gt; <text:span>世界</text:span></text:p><text:p>Second line</text:p></style:footer>', '<text:p>BODY marker</text:p>', '<style:header><text:p>HEADER marker</text:p></style:header>');
    inspect(await convert(input, route), ["BODY marker"], ["Footer & <é> 世界", "Second line"], ["HEADER marker"]);
  });
  for (const footer of ["", '<style:footer style:display="false"><text:p>Hidden footer</text:p></style:footer>']) {
    it(`omits absent or hidden footers (${route}, ${footer ? "hidden" : "absent"})`, async () => {
      inspect(await convert(document(footer), route), ["BODY marker"]);
    });
  }
}
for (const mode of ["cancel publication", "output limit"] as const) it(`preserves footer source and existing destination on ${mode}`, async () => {
  const input = document('<style:footer><text:p>FOOTER marker</text:p></style:footer>'), previous = encode("previous output");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.odt", input);
  await writeFuseFile(fs, "/input.docx", previous);
  let publishing = false;
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
    filesystem: mode === "cancel publication" ? {...fs, async publish(...args) { publishing = true; controller.abort(); return fs.publish!(...args); }} : fs,
    signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation);
  assert.equal(publishing, mode === "cancel publication");
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});

for (const route of ["command", "file"] as const) {
  for (const [fixture, family] of [["times", "Times New Roman"], ["arial", "Arial"]]) it(`preserves the supplied ${fixture} DOCX footer family (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-font-family/odt-footer-${fixture}11.odt`, import.meta.url)));
    const parts = readZipArchiveEntries(await convert(input, route));
    const footer = parseXml(new TextDecoder().decode(parts.get("word/footer1.xml")));
    const runs = [...elements(footer)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text));
    assert.ok(runs.length);
    for (const run of runs) {
      const fonts = [...elements(run)].find(node => node.localName === "rFonts");
      assert.ok(fonts);
      assert.equal(attribute(fonts, "ascii"), family);
      assert.equal(attribute(fonts, "hAnsi"), family);
    }
  });
  it(`preserves inherited and nested DOCX footer families with fields and paragraphs (${route})`, async () => {
    const styles = '<style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-family="Times New Roman"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/><style:style style:name="Mono" style:family="text"><style:text-properties fo:font-family="Courier New"/></style:style><style:style style:name="Sans" style:family="text"><style:text-properties fo:font-family="Arial"/></style:style>';
    const input = document('<style:footer><text:p text:style-name="Child">Serif<text:span text:style-name="Mono">Mono<text:span text:style-name="Sans">Sans</text:span>Mono</text:span>Serif<text:page-number>1</text:page-number></text:p><text:p text:style-name="Child">End<text:page-count>1</text:page-count></text:p></style:footer>', undefined, undefined, styles);
    const parts = readZipArchiveEntries(await convert(input, route));
    const footer = parseXml(new TextDecoder().decode(parts.get("word/footer1.xml")));
    const runs = [...elements(footer)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text));
    assert.deepEqual(runs.map(run => [run.children.find(node => node.localName === "t")!.text, attribute([...elements(run)].find(node => node.localName === "rFonts")!, "ascii")]), [["Serif", "Times New Roman"], ["Mono", "Courier New"], ["Sans", "Arial"], ["Mono", "Courier New"], ["Serif", "Times New Roman"], ["End", "Times New Roman"]]);
    assert.equal(footer.children.filter(node => node.localName === "p").length, 2);
    assert.deepEqual([...elements(footer)].filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()), ["PAGE", "NUMPAGES"]);
  });
}

for (const route of ["command", "file"] as const) {
  it(`preserves authored bold in the supplied DOCX footer (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-footer-bold11.odt", import.meta.url)));
    const output = await convert(input, route);
    inspect(output, ["BODY marker"], ["FOOTER marker"]);
    const parts = readZipArchiveEntries(output);
    const footer = parseXml(new TextDecoder().decode(parts.get("word/footer1.xml")));
    const runs = [...elements(footer)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text));
    assert.ok(runs.length);
    for (const run of runs) assert.ok(run.children.find(node => node.localName === "rPr")?.children.some(node => node.localName === "b" && attribute(node, "val") !== "0"));
    assert.equal([...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].some(node => node.localName === "b"), false, "body stays regular");
  });

  it(`preserves inherited, explicit off and nested bold in mixed DOCX footers (${route})`, async () => {
    const styles = '<style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/><style:style style:name="Normal" style:family="text"><style:text-properties fo:font-weight="normal"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="Inherited" style:family="text" style:parent-style-name="Bold"/><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Parent"><style:text-properties fo:font-weight="normal"/></style:style>';
    const input = document('<style:footer><text:p text:style-name="Child">A<text:span text:style-name="Normal">B<text:span text:style-name="Inherited">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Normal"/>G<text:page-number>1</text:page-number></text:p><text:p text:style-name="Reset">H<text:span text:style-name="Bold">I</text:span>J<text:page-count>1</text:page-count></text:p><text:p>K</text:p></style:footer>', undefined, '<style:header><text:p>HEADER marker</text:p></style:header>', styles);
    const output = await convert(input, route);
    inspect(output, ["BODY marker"], ["ABCDEFG", "HIJ", "K"], ["HEADER marker"]);
    const parts = readZipArchiveEntries(output);
    const footer = parseXml(new TextDecoder().decode(parts.get("word/footer1.xml")));
    const runs = [...elements(footer)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text));
    assert.deepEqual(runs.flatMap(run => {
      const bold = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "b");
      assert.ok(bold, "resolved bold on/off is explicit on each footer run");
      return [...run.children.find(node => node.localName === "t")!.text].map(text => [text, attribute(bold, "val") !== "0"]);
    }), [..."ABCDEFGHIJK"].map((text, index) => [text, [0, 2, 3, 5, 6, 8].includes(index)]));
    assert.deepEqual([...elements(footer)].filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()), ["PAGE", "NUMPAGES"]);
    assert.equal([...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].some(node => node.localName === "b"), false, "body stays regular");
  });

  it(`preserves default bold with a regular footer override (${route})`, async () => {
    const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:default-style><style:style style:name="Normal" style:family="paragraph"><style:text-properties fo:font-weight="normal"/></style:style>';
    const parts = readZipArchiveEntries(await convert(document('<style:footer><text:p>Bold</text:p><text:p text:style-name="Normal">Regular</text:p></style:footer>', '<text:p text:style-name="Normal">BODY marker</text:p>', undefined, styles), route));
    const footer = parseXml(new TextDecoder().decode(parts.get("word/footer1.xml")));
    assert.deepEqual([...elements(footer)].filter(node => node.localName === "b").map(node => attribute(node, "val") !== "0"), [true, false]);
  });
}
