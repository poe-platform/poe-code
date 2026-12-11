import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, alignment = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}>${alignment ? `<style:paragraph-properties fo:text-align="${alignment}"/>` : ""}</style:style>`;
function document(body: string, automatic: string, styles?: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    ...(styles === undefined ? {} : {"styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles></office:document-styles>`)})
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
async function convert(input: Uint8Array, route: "command" | "file", expected: string[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const paragraphs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(p => p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "jc")?.attributes.find(a => a.localName === "val")?.value), expected);
    const pdf = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout, stderr});
    assert.equal(pdf.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const lines = new Map<number, typeof glyphs>();
    for (const glyph of glyphs) lines.set(glyph.baselineY, [...(lines.get(glyph.baselineY) ?? []), glyph]);
    assert.equal(lines.size, expected.length);
    const extents = [...lines.values()].map(line => [line[0]!.bbox[0], line.at(-1)!.bbox[2]]);
    const left = Math.min(...extents.map(e => e[0]!)), right = Math.max(...extents.map(e => e[1]!));
    for (const [i, extent] of extents.entries()) {
      const actual = expected[i] === "center" ? (extent[0]! + extent[1]!) / 2 : expected[i] === "right" ? extent[1]! : extent[0]!;
      const target = expected[i] === "center" ? 306 : expected[i] === "right" ? right : left;
      assert.ok(Math.abs(actual - target) < 0.02, `${expected[i]}: ${actual} versus ${target}`);
    }
  } finally { await fs.destroy(); }
}
for (const route of ["command", "file"] as const) {
  it(`preserves supplied centered ODT as DOCX (${route})`, async () => {
    await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-alignment/input.odt", import.meta.url))), route, ["center"]);
  });
  it(`preserves separate paragraphs, inherited alignment, defaults and overrides (${route})`, async () => {
    await convert(document('<text:p text:style-name="Left">Marker</text:p><text:p text:style-name="Child">Marker</text:p><text:h text:style-name="Right">Marker</text:h><text:p>Marker</text:p><text:p text:style-name="Missing">Marker</text:p>',
      style("Child", "", "Parent") + style("Left", "left", "Parent") + style("Right", "right", "Parent"),
      style("Parent", "center") + '<style:default-style style:family="paragraph"><style:paragraph-properties fo:text-align="center"/><style:text-properties fo:font-weight="bold"/></style:default-style>'), route, ["left", "center", "right", "center", "center"]);
  });
  it(`resolves automatic alignment without styles.xml (${route})`, async () => {
    await convert(document('<text:p text:style-name="Left">Marker</text:p><text:p text:style-name="Center">Marker</text:p><text:p text:style-name="Right">Marker</text:p>', style("Left", "start") + style("Center", "center") + style("Right", "end")), route, ["left", "center", "right"]);
  });
}

for (const mode of ["cycle", "cancel", "output-limit"] as const) it(`preserves source and previous DOCX on alignment ${mode}`, async () => {
  const input = document('<text:p text:style-name="A">Marker</text:p>', mode === "cycle" ? style("A", "", "B") + style("B", "", "A") : style("A", "center"));
  const previous = encode("previous DOCX"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "cycle") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  } finally { await fs.destroy(); }
});
