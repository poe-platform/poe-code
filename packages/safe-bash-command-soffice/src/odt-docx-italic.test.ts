import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, posture: string) => `<style:style style:name="${name}" style:family="${family}"><style:text-properties fo:font-style="${posture}"/></style:style>`;
function document(body: string, defaults = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Italic", "paragraph", "italic")}${style("Normal", "text", "normal")}<style:style style:name="Upright" style:family="paragraph" style:parent-style-name="Parent"><style:text-properties fo:font-style="normal"/></style:style><style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/><style:style style:name="Emphasis" style:family="text" style:parent-style-name="NamedEmphasis"/></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${style("Parent", "paragraph", "italic")}${style("NamedEmphasis", "text", "italic")}${defaults}</office:styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(output: Uint8Array, text: string, postures: boolean[]) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(new TextDecoder().decode(bytes));
  assert.ok(parts.has("[Content_Types].xml"));
  assert.ok(parts.has("_rels/.rels"));
  const runs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  let actual = "";
  const italic: boolean[] = [];
  for (const run of runs) {
    const content = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    const property = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "i");
    const enabled = property !== undefined && !["0", "false", "off"].includes(property.attributes.find(attr => attr.localName === "val")?.value ?? "1");
    actual += content; italic.push(...Array<boolean>([...content].length).fill(enabled));
  }
  assert.equal(actual, text);
  assert.deepEqual(italic, postures);
  return runs;
}
async function convert(input: Uint8Array, route: "command" | "file" | "map") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "docx", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const files = new Map([["/input.odt", input]]);
  const result = route === "map" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(files.get("/input.odt"), input);
  return route === "map" ? files.get("/input.docx")! : readFuseFile(fs, "/input.docx");
}
for (const route of ["command", "file", "map"] as const) {
  it(`preserves exact original italic text in DOCX (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-italic.odt", import.meta.url)));
    inspect(await convert(input, route), "ODT styled", Array<boolean>(10).fill(true));
  });
  it(`resolves named and automatic paragraph/text styles with nested normal controls (${route})`, async () => {
    const input = document('<text:p text:style-name="Italic">A<text:span>B</text:span><text:span text:style-name="Normal">C<text:span text:style-name="Emphasis">D</text:span>E</text:span>F</text:p><text:p text:style-name="Child">G</text:p><text:p>H<text:span text:style-name="Emphasis">I</text:span>J</text:p>');
    inspect(await convert(input, route), "ABCDEFGHIJ", [true, true, false, true, false, true, true, false, true, false]);
  });
  it(`preserves plain whitespace, entities, Unicode and explicit normal under default italic (${route})`, async () => {
    const input = document('<text:p>A <text:span text:style-name="Normal">&amp; é🙂</text:span> Z</text:p>', '<style:default-style style:family="paragraph"><style:text-properties fo:font-style="italic"/></style:default-style>');
    inspect(await convert(input, route), "A & é🙂 Z", [true, true, false, false, false, false, true, true]);
  });
  it(`keeps bold and italic independent across nested spans and paragraph resets (${route})`, async () => {
    const input = document('<text:p text:style-name="Italic">A<text:span text:style-name="Strong">B<text:span text:style-name="Normal">C</text:span>D</text:span>E</text:p><text:p text:style-name="Upright">F</text:p><text:h text:style-name="Child">G</text:h><text:p>H</text:p>');
    const runs = inspect(await convert(input, route), "ABCDEFGH", [true, true, false, true, true, false, true, false]);
    assert.deepEqual(runs.map(run => run.children.find(node => node.localName === "rPr")?.children.some(node => node.localName === "b") ?? false), [false, true, true, true, false, false, false, false]);
    for (const index of [2, 5]) {
      const posture = runs[index]!.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "i");
      assert.equal(posture?.attributes.find(attr => attr.localName === "val")?.value, "0");
    }
  });
  it(`keeps italic scoped to table paragraphs and cells (${route})`, async () => {
    const input = document('<table:table><table:table-row><table:table-cell><text:p text:style-name="Italic">A<text:span text:style-name="Normal">B</text:span>C</text:p><text:p>D</text:p></table:table-cell><table:table-cell><text:p>E<text:span text:style-name="Emphasis">F</text:span>G</text:p></table:table-cell></table:table-row></table:table><text:p>H</text:p>');
    inspect(await convert(input, route), "ABCDEFGH", [true, false, true, false, false, true, false, false]);
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`preserves original bytes and destination on italic DOCX ${mode}`, async () => {
  const input = document('<text:p text:style-name="Italic">Italic text</text:p>'), previous = Uint8Array.of(1, 2, 3);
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
