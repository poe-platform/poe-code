import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
function document(body: string, automatic = "", named = "", faces = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:font-face-decls>${faces}</office:font-face-decls><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:font-face-decls><style:font-face style:name="Serif" svg:font-family="'Times New Roman'"/></office:font-face-decls><office:styles>${named}</office:styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(output: Uint8Array, expected: [string, string | undefined][]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(new TextDecoder().decode(bytes));
  const runs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  const actual: [string, string | undefined][] = [];
  for (const run of runs) {
    const content = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    const property = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "rFonts");
    const ascii = property?.attributes.find(attr => attr.localName === "ascii")?.value;
    const hAnsi = property?.attributes.find(attr => attr.localName === "hAnsi")?.value;
    assert.equal(hAnsi, ascii);
    actual.push(...Array.from(content, c => [c, ascii] as [string, string | undefined]));
  }
  assert.deepEqual(actual, expected.flatMap(([text, family]) => Array.from(text, c => [c, family])));
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, "/input.docx");
  } finally { await fs.destroy(); }
}
{
  it(`preserves the authored Times New Roman family from the original ODT (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-serif.odt", import.meta.url)));
    inspect(await convert(input, "command"), [["ODT styled", "Times New Roman"]]);
  });
  it(`inherits paragraph and character families and restores nested inline overrides (command)`, async () => {
    const input = document('<text:p>Before</text:p><text:p text:style-name="Child">A<text:span>B</text:span><text:span text:style-name="MonoChild">C<text:span text:style-name="Sans">é&amp;</text:span>D</text:span>E</text:p><text:p>After</text:p>',
      style("Child", "paragraph", "", "Parent") + style("MonoChild", "text", "", "Parent") + style("Sans", "text", 'fo:font-family="Arial"'),
      style("Parent", "paragraph", 'style:font-name="Serif" fo:font-size="14pt" fo:font-weight="bold" fo:font-style="italic"') + style("Parent", "text", 'fo:font-family="Courier New"'));
    inspect(await convert(input, "command"), [["Before", "Liberation Serif"], ["AB", "Times New Roman"], ["C", "Courier New"], ["é&", "Arial"], ["D", "Courier New"], ["E", "Times New Roman"], ["After", "Liberation Serif"]]);
  });
  it(`keeps font aliases local to their XML part and restores defaults across cells (command)`, async () => {
    const input = document('<text:h text:style-name="Child">A</text:h><table:table><table:table-row><table:table-cell><text:p text:style-name="Local">B</text:p></table:table-cell><table:table-cell><text:p>C</text:p></table:table-cell></table:table-row></table:table><text:p text:style-name="Sans">D</text:p><text:p>E</text:p>',
      style("Child", "paragraph", "", "Parent") + style("Local", "paragraph", 'style:font-name="Serif"') + style("Sans", "paragraph", 'fo:font-family="Arial"'),
      style("Parent", "paragraph", 'style:font-name="Serif"') + '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Liberation Sans"/></style:default-style>',
      '<style:font-face style:name="Serif" svg:font-family="&quot;Courier New&quot;"/>');
    inspect(await convert(input, "command"), [["A", "Times New Roman"], ["B", "Courier New"], ["C", "Liberation Sans"], ["D", "Arial"], ["E", "Liberation Sans"]]);
  });
  it(`retains original unknown and escaped family names instead of substituting PDF faces (command)`, async () => {
    const input = document('<text:p text:style-name="Custom">A<text:span text:style-name="Quoted">B</text:span>C</text:p>',
      style("Custom", "paragraph", 'fo:font-family="A&amp;B &quot;Display&quot; 字体"') + style("Quoted", "text", 'fo:font-family="&quot;Family, One&quot;, serif"'));
    inspect(await convert(input, "command"), [["A", 'A&B "Display" 字体'], ["B", "Family, One"], ["C", 'A&B "Display" 字体']]);
  });
}
it("preserves long Unicode family names and decodes XML entities exactly once", async () => {
  const family = "Face" + "字".repeat(5500) + "&quot;";
  const input = document('<text:p text:style-name="Long">A</text:p>', style("Long", "paragraph", `fo:font-family="${family.replaceAll("&", "&amp;")}"`));
  const output = await convert(input, "command");
  inspect(output, [["A", family]]);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
  const properties = [...elements(xml)].find(node => node.localName === "pPr");
  const mark = properties?.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "rFonts");
  assert.equal(mark?.attributes.find(attr => attr.localName === "ascii")?.value, family);
  assert.equal(mark?.attributes.find(attr => attr.localName === "hAnsi")?.value, family);
});
it("keeps ordinary paragraph families independent of final spans, styled breaks and adjacent paragraphs", async () => {
  const input = document('<text:p text:style-name="Body">A<text:span text:style-name="Visible">Z</text:span><text:span text:style-name="Break"><text:line-break/></text:span></text:p><text:p>Reset</text:p><text:p text:style-name="Body">Again</text:p>',
    style("Body", "paragraph", 'fo:font-family="Courier New" fo:font-size="24pt"') +
    style("Visible", "text", 'fo:font-family="Times New Roman" fo:font-size="12pt"') +
    style("Break", "text", 'fo:font-family="Arial" fo:font-size="36pt"'));
  const output = await convert(input, "file");
  inspect(output, [["A", "Courier New"], ["Z", "Times New Roman"], ["Reset", "Liberation Serif"], ["Again", "Courier New"]]);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
  const paragraphs = [...elements(xml)].filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(p => p.children.find(node => node.localName === "pPr")?.children
    .find(node => node.localName === "rPr")?.children.find(node => node.localName === "rFonts")?.attributes
    .find(attr => attr.localName === "ascii")?.value), ["Courier New", "Liberation Serif", "Courier New"]);
});
for (const failure of ["output limit", "cancellation"] as const) it(`preserves font-family source and existing DOCX on ${failure}`, async () => {
  const input = document('<text:p text:style-name="Mono">Marker</text:p>', style("Mono", "paragraph", 'fo:font-family="Courier New"'));
  const previous = encode("previous DOCX"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const reason = new Error("cancel family conversion");
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
