import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, weight: string) => `<style:style style:name="${name}" style:family="${family}"><style:text-properties fo:font-weight="${weight}"/></style:style>`;
function document(body: string, defaults = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Bold", "paragraph", "bold")}${style("Normal", "text", "normal")}<style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/><style:style style:name="Strong" style:family="text" style:parent-style-name="NamedStrong"/></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${style("Parent", "paragraph", "bold")}${style("NamedStrong", "text", "bold")}${defaults}</office:styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(output: Uint8Array, text: string, weights: boolean[]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(new TextDecoder().decode(bytes));
  assert.ok(parts.has("[Content_Types].xml"));
  assert.ok(parts.has("_rels/.rels"));
  const runs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  let actual = "";
  const bold: boolean[] = [];
  for (const run of runs) {
    const content = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    const property = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "b");
    const enabled = property !== undefined && !["0", "false", "off"].includes(property.attributes.find(attr => attr.localName === "val")?.value ?? "1");
    actual += content; bold.push(...Array<boolean>([...content].length).fill(enabled));
  }
  assert.equal(actual, text);
  assert.deepEqual(bold, weights);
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
  it(`preserves exact original bold text in DOCX (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-bold.odt", import.meta.url)));
    inspect(await convert(input, route), "ODT styled", Array<boolean>(10).fill(true));
  });
  it(`resolves named and automatic paragraph/text styles with nested normal controls (${route})`, async () => {
    const input = document('<text:p text:style-name="Bold">A<text:span>B</text:span><text:span text:style-name="Normal">C<text:span text:style-name="Strong">D</text:span>E</text:span>F</text:p><text:p text:style-name="Child">G</text:p><text:p>H<text:span text:style-name="Strong">I</text:span>J</text:p>');
    inspect(await convert(input, route), "ABCDEFGHIJ", [true, true, false, true, false, true, true, false, true, false]);
  });
  it(`preserves plain whitespace, entities, Unicode and explicit normal under default bold (${route})`, async () => {
    const input = document('<text:p>A <text:span text:style-name="Normal">&amp; é🙂</text:span> Z</text:p>', '<style:default-style style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:default-style>');
    inspect(await convert(input, route), "A & é🙂 Z", [true, true, false, false, false, false, true, true]);
  });
  it(`keeps bold scoped to table paragraphs and cells (${route})`, async () => {
    const input = document('<table:table><table:table-row><table:table-cell><text:p text:style-name="Bold">A<text:span text:style-name="Normal">B</text:span>C</text:p><text:p>D</text:p></table:table-cell><table:table-cell><text:p>E<text:span text:style-name="Strong">F</text:span>G</text:p></table:table-cell></table:table-row></table:table><text:p>H</text:p>');
    inspect(await convert(input, route), "ABCDEFGH", [true, false, true, false, false, true, false, false]);
  });
}

it("keeps default bold together with DOCX images and header parts", async () => {
  const image = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-images/input.odt", import.meta.url)));
  const header = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-header.odt", import.meta.url)));
  const entries = Object.fromEntries(readZipArchiveEntries(image));
  const styles = new TextDecoder().decode(readZipArchiveEntries(header).get("styles.xml"));
  entries["styles.xml"] = encode(styles.replace("<office:styles>", '<office:styles><style:default-style style:family="paragraph"><style:text-properties xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" fo:font-weight="bold"/></style:default-style>'));
  const output = await convert(createStoredZipArchive(entries), "command");
  inspect(output, "ROUNDTRIP marker", Array<boolean>(16).fill(true));
  const parts = readZipArchiveEntries(output);
  assert.ok(parts.has("word/header1.xml"));
  assert.deepEqual(parts.get("word/media/image1.png"), Object.entries(entries).find(([name]) => name.startsWith("Pictures/"))![1]);
  assert.equal(parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).children.length, 2);
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves original bytes and destination on bold DOCX ${mode}`, async () => {
  const input = document('<text:p text:style-name="Bold">Bold text</text:p>'), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
});
