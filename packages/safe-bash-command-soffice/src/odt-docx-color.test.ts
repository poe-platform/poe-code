import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, color = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}>${color ? `<style:text-properties fo:color="#${color}"/>` : ""}</style:style>`;
const document = (body: string, automatic = "", styles = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) parseXml(new TextDecoder().decode(bytes));
  const runs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "r");
  return runs.flatMap(run => {
    const text = [...elements(run)].filter(node => node.localName === "t").map(node => node.text).join("");
    const value = run.children.find(node => node.localName === "rPr")?.children.find(node => node.localName === "color")?.attributes.find(attr => attr.localName === "val")?.value;
    const rgb = value === undefined ? 0 : parseInt(value, 16);
    return Array.from(text).map(unicode => ({unicode, color: {r: (rgb >> 16) / 255, g: ((rgb >> 8) & 255) / 255, b: (rgb & 255) / 255}, value}));
  });
}

async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  if (previous) await writeFuseFile(fs, "/input.docx", previous);
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  return {result, diagnostic, output: await readFuseFile(fs, "/input.docx")};
}

for (const route of ["command", "file"] as const) {
  it(`preserves the supplied automatic paragraph style color (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-color.odt", import.meta.url)));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = inspect(output);
    assert.equal(glyphs.map(g => g.unicode).join(""), "ODT marker");
    assert.ok(glyphs.every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
  });

  it(`resolves span, inherited paragraph and default colors without leaking (${route})`, async () => {
    const input = document('<text:p text:style-name="Child">  Ré&amp;<text:span text:style-name="BlueChild">Blue<text:span text:style-name="Black">Black</text:span>Blue</text:span>Red  </text:p><text:p text:style-name="Direct">Direct</text:p><text:p text:style-name="Plain">Default</text:p><text:p>Unstyled</text:p><text:p text:style-name="Missing">Missing</text:p>',
      style("Child", "paragraph", "", "Parent") + style("Direct", "paragraph", "112233", "Parent") + style("BlueChild", "text", "", "Blue") + style("Black", "text", "000000"),
      '<style:default-style style:family="paragraph"><style:text-properties fo:color="#00ff00"/></style:default-style>' + style("Parent", "paragraph", "FF0000") + style("Plain", "paragraph") + style("Blue", "text", "0000FF") + style("Parent", "text", "FFFFFF"));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = inspect(output);
    const expected = [["  Ré&", [255, 0, 0]], ["Blue", [0, 0, 255]], ["Black", [0, 0, 0]], ["Blue", [0, 0, 255]], ["Red  ", [255, 0, 0]], ["Direct", [17, 34, 51]], ["DefaultUnstyledMissing", [0, 255, 0]]] as const;
    assert.ok(glyphs.slice(9, 14).every(g => g.value === "000000"));
    assert.deepEqual(glyphs.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))]), expected.flatMap(([text, color]) => Array.from(text).map(c => [c, color])));
  });

  it(`leaves unrelated paragraphs at their existing color (${route})`, async () => {
    const {output, result, diagnostic} = await convert(document('<text:p>Before</text:p><text:p text:style-name="Red">Red</text:p><text:p>After</text:p>', style("Red", "paragraph", "FF0000")), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = inspect(output);
    assert.ok(glyphs.slice(6, 9).every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
    assert.ok([...glyphs.slice(0, 6), ...glyphs.slice(9)].every(g => g.color.r === g.color.g && g.color.g === g.color.b));
  });

  it(`uses automatic styles without styles.xml and restores span paint (${route})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document('<text:p text:style-name="Red"><text:span text:style-name="Empty">Red</text:span><text:span text:style-name="Blue">Blue<text:span text:style-name="Empty">Nested</text:span></text:span>Red</text:p><text:p>Gray</text:p>', style("Red", "paragraph", "FF0000") + style("Blue", "text", "0000FF") + style("Empty", "text"))));
    delete entries["styles.xml"];
    const {result, diagnostic, output} = await convert(createStoredZipArchive(entries), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = inspect(output);
    assert.equal(glyphs.map(g => g.unicode).join(""), "RedBlueNestedRedGray");
    assert.ok([...glyphs.slice(0, 3), ...glyphs.slice(13, 16)].every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
    assert.ok(glyphs.slice(3, 13).every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 1));
    assert.ok(glyphs.slice(16).every(g => g.color.r === g.color.g && g.color.g === g.color.b));
  });

  it(`preserves the destination on cyclic span color inheritance (${route})`, async () => {
    const previous = encode("previous output");
    const {result, diagnostic, output} = await convert(document('<text:p><text:span text:style-name="A">Cycle</text:span></text:p>', style("A", "text", "", "B") + style("B", "text", "", "A")), route, previous);
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("inheritance cycle"));
    assert.deepEqual(output, previous);
  });

  it(`preserves the destination on cyclic color inheritance (${route})`, async () => {
    const previous = encode("previous output");
    const {result, output} = await convert(document('<text:p text:style-name="A">Cycle</text:p>', style("A", "paragraph", "", "B") + style("B", "paragraph", "", "A")), route, previous);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(output, previous);
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`cleans up retained ODT colors on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel color conversion");
  const source = document('<text:p text:style-name="Red">Red</text:p>'.repeat(50), style("Red", "paragraph", "FF0000")), previous = encode("previous output");
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.docx", previous);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
});

it("resolves hyperlink color inheritance, nested overrides and cached colorless styles", async () => {
  const link = (name: string, text: string) => `<text:a text:style-name="${name}">${text}</text:a>`;
  const input = document('<text:p text:style-name="Blue">A' + link("Child", 'B<text:span text:style-name="Black">C</text:span>D') +
    'E' + link("Empty", "F") + link("Missing", 'G<text:span text:style-name="Empty">H</text:span>I') + 'J</text:p>' +
    '<text:p text:style-name="Red">' + link("Empty", "K") + 'L</text:p>',
    style("Child", "text", "", "Red") + style("Empty", "text") + style("Black", "text", "000000"),
    style("Blue", "paragraph", "3466A3") + style("Red", "paragraph", "C42828") + style("Red", "text", "C42828"));
  const {result, diagnostic, output} = await convert(input, "command");
  assert.equal(result.exitCode, 0, diagnostic);
  const glyphs = inspect(output);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKL");
  assert.deepEqual(glyphs.map(g => g.value), ["3466A3", "C42828", "000000", "C42828", "3466A3", "3466A3", "000080", "000080", "000080", "3466A3", "C42828", "C42828"]);
});

it("keeps colors and bold together in table cells without leaking into following paragraphs", async () => {
  const input = document('<table:table><table:table-row><table:table-cell><text:p text:style-name="Red">A<text:span text:style-name="Blue">B</text:span>C</text:p></table:table-cell><table:table-cell><text:p>D</text:p></table:table-cell></table:table-row></table:table><text:p>E</text:p>',
    '<style:style style:name="Red" style:family="paragraph"><style:text-properties fo:color="#ff0000" fo:font-weight="bold"/></style:style>' + style("Blue", "text", "0000ff"));
  const {result, diagnostic, output} = await convert(input, "command");
  assert.equal(result.exitCode, 0, diagnostic);
  const glyphs = inspect(output);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDE");
  assert.deepEqual(glyphs.map(g => g.value), ["FF0000", "0000FF", "FF0000", undefined, undefined]);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml")));
  const runs = [...elements(xml)].filter(node => node.localName === "r");
  assert.deepEqual(runs.map(run => [...elements(run)].some(node => node.localName === "b")), [true, true, true, false, false]);
});
