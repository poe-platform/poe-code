import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const level = (depth: number, bullet: string, font = "") => `<text:list-level-style-bullet text:level="${depth}" text:bullet-char="${bullet}"><style:list-level-properties text:space-before="${18 * (depth - 1)}pt" text:min-label-width="18pt"/>${font}</text:list-level-style-bullet>`;
function document(body: string, levels: string, named = false) {
  const styles = `<text:list-style style:name="L">${levels}</text:list-style>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${named ? "" : styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:font-face-decls><style:font-face style:name="BulletFont" svg:font-family="'Wingdings'"/></office:font-face-decls><office:styles>${named ? styles : ""}</office:styles></office:document-styles>`)
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const child = (node: XmlElement, name: string) => node.children.find(n => n.localName === name)!;
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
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
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const xml = (name: string) => { assert.ok(parts.has(name), name); return parseXml(new TextDecoder().decode(parts.get(name))); };
    const paragraphs = [...elements(xml("word/document.xml"))].filter(n => n.localName === "p");
    const numbering = xml("word/numbering.xml");
    assert.ok(xml("[Content_Types].xml").children.some(n => attr(n, "PartName") === "/word/numbering.xml" && attr(n, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"));
    assert.ok(xml("word/_rels/document.xml.rels").children.some(n => attr(n, "Target") === "numbering.xml" && attr(n, "Type")?.endsWith("/numbering")));
    return paragraphs.map(p => {
      const text = [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("");
      const numPr = child(child(p, "pPr"), "numPr");
      if (!numPr) return {text};
      const id = attr(child(numPr, "numId"), "val"), depth = attr(child(numPr, "ilvl"), "val");
      const num = numbering.children.find(n => n.localName === "num" && attr(n, "numId") === id)!;
      assert.ok(num, `numbering instance ${id}`);
      const abstractId = attr(child(num, "abstractNumId"), "val");
      const definition = numbering.children.find(n => n.localName === "abstractNum" && attr(n, "abstractNumId") === abstractId)!;
      assert.ok(definition, `numbering definition ${abstractId}`);
      const rule = definition.children.find(n => n.localName === "lvl" && attr(n, "ilvl") === depth)!;
      assert.ok(rule, `level ${depth}`);
      assert.equal(attr(child(rule, "numFmt"), "val"), "bullet");
      const fonts = rule.children.find(n => n.localName === "rPr")?.children.find(n => n.localName === "rFonts");
      return {text, id, depth: Number(depth), bullet: attr(child(rule, "lvlText"), "val"), font: fonts ? attr(fonts, "ascii") : undefined,
        left: attr(child(child(rule, "pPr"), "ind"), "left"), hanging: attr(child(child(rule, "pPr"), "ind"), "hanging")};
    });
  } finally { await fs.destroy(); }
}
for (const route of ["command", "file"] as const) {
  it(`preserves supplied ODT bullets as editable DOCX list paragraphs (${route})`, async () => {
    const paragraphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-bullet-list.odt", import.meta.url))), route);
    assert.deepEqual(paragraphs.map(p => [p.text, p.depth, p.bullet, p.left, p.hanging]), [["Alpha item", 0, "•", "360", "360"], ["Beta item", 0, "•", "360", "360"]]);
    assert.equal(paragraphs[0]!.id, paragraphs[1]!.id);
  });
  it(`retains non-default and nested bullets, symbol fonts, empty items and paragraph order (${route})`, async () => {
    const input = document('<text:p>Before</text:p><text:list text:style-name="L"><text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>Outer</text:p><text:p>Continued</text:p><text:list><text:list-item><text:p>Inner</text:p></text:list-item></text:list><text:p>Resumed</text:p></text:list-item><text:list-item><text:p/></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list><text:p>After</text:p>', level(1, "–", '<style:text-properties fo:font-family="Arial"/>') + level(2, "&#xF0A7;", '<style:text-properties style:font-name="BulletFont"/>'), true);
    const paragraphs = await convert(input, route);
    assert.deepEqual(paragraphs.map(p => [p.text, p.depth, p.bullet]), [["Before", undefined, undefined], ["Header", undefined, undefined], ["Outer", 0, "–"], ["Continued", undefined, undefined], ["Inner", 1, "\uf0a7"], ["Resumed", undefined, undefined], ["", 0, "–"], ["Next", 0, "–"], ["After", undefined, undefined]]);
    assert.equal(paragraphs[2]!.font, "Arial");
    assert.equal(paragraphs[4]!.font, "Wingdings");
    assert.equal(paragraphs[4]!.left, "720");
    assert.equal(paragraphs[2]!.id, paragraphs[4]!.id);
  });
}
for (const mode of ["cancel", "output-limit", "input-limit"] as const) it(`keeps bullet-list source and previous DOCX intact on ${mode}`, async () => {
  const input = document('<text:list text:style-name="L"><text:list-item><text:p>Item</text:p></text:list-item></text:list>', level(1, "•"));
  const previous = encode("previous DOCX"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: 1} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
