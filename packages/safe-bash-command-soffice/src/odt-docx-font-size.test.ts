import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
function document(body: string, automatic = "", named = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(output: Uint8Array, text: string, sizes: (number | undefined)[]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(new TextDecoder().decode(bytes));
  const runs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  let actual = "";
  const actualSizes: (number | undefined)[] = [];
  for (const run of runs) {
    const content = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    const property = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "sz");
    const size = property?.attributes.find(attr => attr.localName === "val")?.value;
    actual += content;
    actualSizes.push(...Array<number | undefined>([...content].length).fill(size === undefined ? undefined : Number(size) / 2));
  }
  assert.equal(actual, text);
  assert.deepEqual(actualSizes, sizes);
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return readFuseFile(fs, "/input.docx");
}
for (const route of ["command", "file"] as const) {
  it(`preserves the original 24pt ODT fixture in DOCX (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-size.odt", import.meta.url)));
    inspect(await convert(input, route), "ODT marker", Array<number>(10).fill(24));
  });
  it(`preserves mixed 11/24pt spans, nested inheritance and ordinary controls (${route})`, async () => {
    const input = document('<text:p text:style-name="Large">A<text:span>B</text:span><text:span text:style-name="Normal">é&amp;<text:span>C</text:span><text:span text:style-name="Large">D</text:span>E</text:span>F</text:p><text:p>G</text:p>',
      style("Large", "paragraph", 'fo:font-size="24pt"') + style("Normal", "text", 'fo:font-size="11pt"') + style("Large", "text", 'fo:font-size="24pt"'));
    inspect(await convert(input, route), "ABé&CDEFG", [24, 24, 11, 11, 11, 24, 11, 24, undefined]);
  });
  it(`resolves named parents and defaults without leaking between paragraphs and cells (${route})`, async () => {
    const input = document('<table:table><table:table-row><table:table-cell><text:p text:style-name="Child">A<text:span text:style-name="SpanChild">B</text:span>C</text:p><text:p>D</text:p></table:table-cell><table:table-cell><text:p>E</text:p></table:table-cell></table:table-row></table:table><text:p>F</text:p>',
      style("Child", "paragraph", "", "Parent") + style("SpanChild", "text", "", "Parent"),
      style("Parent", "paragraph", 'fo:font-size="24pt"') + style("Parent", "text", 'fo:font-size="11pt"') + '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="10pt"/></style:default-style>');
    inspect(await convert(input, route), "ABCDEF", [24, 11, 24, 10, 10, 10]);
  });
  it(`exports half-point sizes and absolute units together with emphasis (${route})`, async () => {
    const input = document('<text:p text:style-name="Half">A<text:span text:style-name="Inches">B</text:span>C</text:p>',
      style("Half", "paragraph", 'fo:font-size="10.5pt" fo:font-weight="bold" fo:font-style="italic"') + style("Inches", "text", 'fo:font-size="0.5in"'));
    const output = await convert(input, route);
    inspect(output, "ABC", [10.5, 36, 10.5]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/roundtrip.docx", output);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/roundtrip.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const glyphs = (await PdfDocument.load(await readFuseFile(fs, "/roundtrip.pdf"))).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontSize, g.fontName]), [["A", 10.5, "Helvetica-BoldOblique"], ["B", 36, "Helvetica-BoldOblique"], ["C", 10.5, "Helvetica-BoldOblique"]]);
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`preserves sized ODT source and existing DOCX on ${failure}`, async () => {
  const input = document('<text:p text:style-name="Large">Marker</text:p>', style("Large", "paragraph", 'fo:font-size="24pt"')), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
    inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});
