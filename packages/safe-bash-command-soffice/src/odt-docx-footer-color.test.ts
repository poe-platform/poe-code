import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(footer: string, styles: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p text:style-name="Black">BODY</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}<style:style style:name="Black" style:family="paragraph"><style:text-properties fo:color="#000000"/></style:style></office:styles><office:master-styles><style:master-page style:name="Standard"><style:header><text:p text:style-name="Black">HEADER</text:p></style:header><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(attr => attr.localName === name)?.value;
function inspect(parts: Map<string, Uint8Array>, path: string, expected: [string, string | undefined][]) {
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(path))))];
  const actual = nodes.filter(node => node.localName === "r").flatMap(run => {
    const text = run.children.filter(node => node.localName === "t").map(node => node.text).join("");
    const color = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "color");
    return [...text].map(char => [char, color ? attribute(color, "val") : undefined]);
  });
  assert.deepEqual(actual, expected.flatMap(([text, color]) => [...text].map(char => [char, color])));
  return nodes;
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", encode("previous output"));
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}
{
  it(`preserves the supplied red footer color in DOCX (command)`, async () => {
    const parts = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-footer-color/odt-footer-red.odt", import.meta.url))), "command");
    inspect(parts, "word/footer1.xml", [["FOOTER marker", "FF0000"]]);
    inspect(parts, "word/document.xml", [["BODY marker", undefined]]);
  });
  it(`preserves inherited paragraph color, nested span overrides and story structure (command)`, async () => {
    const styles = '<style:style style:name="Red" style:family="paragraph"><style:text-properties fo:color="#ff0000"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Red"><style:paragraph-properties fo:text-align="center"/></style:style><style:style style:name="Black" style:family="text"><style:text-properties fo:color="#000000"/></style:style><style:style style:name="Green" style:family="text"><style:text-properties fo:color="#12ab34"/></style:style><style:style style:name="Inherited" style:family="text" style:parent-style-name="Green"/>';
    const input = document('<text:p text:style-name="Child">Red<text:span text:style-name="Black">Black<text:span text:style-name="Inherited">é&amp;<text:span>Green</text:span></text:span>Black</text:span><text:span text:style-name="Black"/>Red<text:line-break/>End<text:page-number>99</text:page-number><text:page-count>99</text:page-count></text:p><text:p text:style-name="Black">Control</text:p><text:p>Default</text:p>', styles);
    const parts = await convert(input, "command");
    const footer = inspect(parts, "word/footer1.xml", [["Red", "FF0000"], ["Black", "000000"], ["é&Green", "12AB34"], ["Black", "000000"], ["RedEnd", "FF0000"], ["Control", "000000"], ["Default", undefined]]);
    assert.equal(footer.filter(node => node.localName === "p").length, 3);
    assert.equal(footer.filter(node => node.localName === "br").length, 1);
    assert.ok(footer.some(node => node.localName === "jc" && attribute(node, "val") === "center"));
    assert.deepEqual(footer.filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()), ["PAGE", "NUMPAGES"]);
    inspect(parts, "word/header1.xml", [["HEADER", "000000"]]);
    inspect(parts, "word/document.xml", [["BODY", "000000"]]);
  });
  it(`preserves default footer color with an explicit black paragraph override (command)`, async () => {
    const parts = await convert(document('<text:p>Red</text:p><text:p text:style-name="Black">Black</text:p><text:p>Red</text:p>', '<style:default-style style:family="paragraph"><style:text-properties fo:color="#FF0000"/></style:default-style>'), "command");
    inspect(parts, "word/footer1.xml", [["Red", "FF0000"], ["Black", "000000"], ["Red", "FF0000"]]);
    inspect(parts, "word/header1.xml", [["HEADER", "000000"]]);
    inspect(parts, "word/document.xml", [["BODY", "000000"]]);
  });
}
