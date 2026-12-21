import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, size: number) => `<style:style style:name="${name}" style:family="${family}"><style:text-properties fo:font-size="${size}pt"/></style:style>`;
function document(footer: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>BODY</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="11pt"/></style:default-style>${style("Large", "paragraph", 24)}${style("Small", "text", 10.5)}${style("Large", "text", 24)}<style:style style:name="Child" style:family="paragraph" style:parent-style-name="Large"><style:paragraph-properties fo:text-align="center"/></style:style></office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function inspect(parts: Map<string, Uint8Array>, path: string, text: string, sizes: number[]) {
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(path))))];
  const actual = nodes.filter(node => node.localName === "r").flatMap(run => {
    const content = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    const property = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "sz");
    return [...content].map(char => [char, property ? Number(attribute(property, "val")) / 2 : undefined]);
  });
  assert.deepEqual(actual, [...text].map((char, index) => [char, sizes[index]]));
  return nodes;
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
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
  it(`preserves the supplied 24pt footer without changing the 11pt body (command)`, async () => {
    const parts = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-footer-size24.odt", import.meta.url))), "command");
    inspect(parts, "word/footer1.xml", "FOOTER marker", Array<number>(13).fill(24));
    inspect(parts, "word/document.xml", "BODY marker", Array<number>(11).fill(11));
  });
  it(`preserves nested size overrides, inherited paragraphs and footer structure (command)`, async () => {
    const input = document('<text:p text:style-name="Child">A<text:span>B</text:span><text:span text:style-name="Small">é&amp;<text:span>C</text:span><text:span text:style-name="Large">D</text:span>E</text:span>F<text:line-break/>G<text:page-number>99</text:page-number><text:page-count>99</text:page-count></text:p><text:p>H</text:p>');
    const parts = await convert(input, "command");
    const footer = inspect(parts, "word/footer1.xml", "ABé&CDEFGH", [24, 24, 10.5, 10.5, 10.5, 24, 10.5, 24, 24, 11]);
    assert.deepEqual(footer.filter(node => node.localName === "fldSimple").map(node => attribute(node, "instr")?.trim()), ["PAGE", "NUMPAGES"]);
    assert.equal(footer.filter(node => node.localName === "p").length, 2);
    assert.equal(footer.filter(node => node.localName === "br").length, 1);
    assert.ok(footer.some(node => node.localName === "jc" && attribute(node, "val") === "center"));
    inspect(parts, "word/document.xml", "BODY", [11, 11, 11, 11]);
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`preserves footer source and existing DOCX on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Large">Footer</text:p>'), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
