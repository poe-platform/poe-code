import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(footer: string, body = '<text:p>BODY marker</text:p>', header = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout">${header}${footer}</style:master-page></office:master-styles></office:document-styles>`)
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
