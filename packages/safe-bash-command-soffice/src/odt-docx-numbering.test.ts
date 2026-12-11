import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const rule = (start = 1) => `<text:list-style style:name="Decimal"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="." text:start-value="${start}"/></text:list-style>`;
const item = (text: string, start?: number) => `<text:list-item${start === undefined ? "" : ` text:start-value="${start}"`}><text:p>${text}</text:p></text:list-item>`;
const list = (items: string) => `<text:list text:style-name="Decimal">${items}</text:list>`;
function document(body: string, styles = rule(), named = false) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${named ? "" : styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    ...(named ? {"styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles></office:document-styles>`)} : {})
  });
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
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
    const xml = (name: string) => {
      assert.ok(parts.has(name), `missing ${name}`);
      return parseXml(new TextDecoder().decode(parts.get(name)));
    };
    const numbering = xml("word/numbering.xml");
    assert.ok(xml("word/_rels/document.xml.rels").children.some(n => attr(n, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" && attr(n, "Target") === "numbering.xml"));
    assert.ok(xml("[Content_Types].xml").children.some(n => attr(n, "PartName") === "/word/numbering.xml" && attr(n, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"));
    const counters = new Map<string, number>();
    return [...elements(xml("word/document.xml"))].filter(n => n.localName === "p").map(p => {
      const text = [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("");
      const properties = child(child(p, "pPr"), "numPr");
      if (!properties) return {text};
      const id = attr(child(properties, "numId"), "val")!;
      const num = numbering.children.find(n => n.localName === "num" && attr(n, "numId") === id);
      assert.ok(num, `missing num ${id}`);
      const abstract = numbering.children.find(n => n.localName === "abstractNum" && attr(n, "abstractNumId") === attr(child(num, "abstractNumId"), "val"));
      assert.ok(abstract, `missing abstractNum for ${id}`);
      const level = abstract.children.find(n => n.localName === "lvl" && attr(n, "ilvl") === attr(child(properties, "ilvl"), "val"));
      assert.ok(level, `missing level for ${id}`);
      if (attr(child(level, "numFmt"), "val") === "bullet") return {text, label: attr(child(level, "lvlText"), "val"), id};
      assert.equal(attr(child(level, "numFmt"), "val"), "decimal");
      const counter = counters.get(id) ?? Number(attr(child(level, "start"), "val"));
      counters.set(id, counter + 1);
      return {text, label: attr(child(level, "lvlText"), "val")!.replace("%1", String(counter)), id};
    });
  } finally { await fs.destroy(); }
}
for (const route of ["command", "file"] as const) {
  it(`preserves supplied ODT decimal list as editable DOCX numbering (${route})`, async () => {
    const result = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-numbered-list.odt", import.meta.url))), route);
    assert.deepEqual(result.map(({text, label}) => ({text, label})), [{text: "Alpha item", label: "1."}, {text: "Beta item", label: "2."}]);
    assert.equal(result[0]!.id, result[1]!.id);
  });
  it(`restarts independent lists and leaves ordinary and continuation paragraphs unnumbered (${route})`, async () => {
    const result = await convert(document(list('<text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>First</text:p><text:p>Continuation</text:p></text:list-item>' + item("Second")) + '<text:p>Between</text:p>' + list(item("Third") + item("Fourth"))), route);
    assert.deepEqual(result.map(p => p.label), [undefined, "1.", undefined, "2.", undefined, "1.", "2."]);
    assert.notEqual(result[1]!.id, result[5]!.id);
  });
  it(`keeps decimal and bullet numbering distinct in one package (${route})`, async () => {
    const bullets = '<text:list-style style:name="Bullet"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/></text:list-style>';
    const result = await convert(document(list(item("One") + item("Two")) + '<text:list text:style-name="Bullet">' + item("Bullet") + '</text:list>' + list(item("Restart")), rule() + bullets), route);
    assert.deepEqual(result.map(p => p.label), ["1.", "2.", "•", "1."]);
    assert.equal(new Set(result.map(p => p.id)).size, 3);
  });
  it(`preserves escaped label prefixes and suffixes (${route})`, async () => {
    const result = await convert(document(list(item("Item")), rule().replace('style:num-suffix="."', 'style:num-prefix="&amp;&quot;" style:num-suffix="&lt;)"')), route);
    assert.equal(result[0]!.label, '&"1<)');
  });
  for (const named of [false, true]) it(`preserves style and item start values with ${named ? "named" : "automatic"} styles (${route})`, async () => {
    const result = await convert(document(list(item("Five") + item("Six") + item("Nine", 9) + item("Ten")) + list(item("Zero", 0) + item("One")), rule(5), named), route);
    assert.deepEqual(result.map(p => p.label), ["5.", "6.", "9.", "10.", "0.", "1."]);
    assert.equal(result[2]!.id, result[3]!.id);
  });
}
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and previous output on numbering ${mode}`, async () => {
  const input = document(list(item("First") + item("Second"))), previous = encode("previous DOCX");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
  } finally { await fs.destroy(); }
});
