import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
interface Position { paragraph: number; offset: number }
interface Bookmark { name: string; start: Position; end?: Position }
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-bookmarks/reference.json", import.meta.url), "utf8")) as {
  paragraphs: string[]; cases: {id: string; sha256: string; bookmarks: Bookmark[]}[];
};
function inspect(document: XmlElement) {
  const paragraphs: string[] = [], marks = new Map<string, Bookmark>();
  let paragraph = -1, offset = 0;
  const walk = (node: XmlElement, parent?: XmlElement) => {
    if (node.localName === "p") { paragraph++; offset = 0; paragraphs.push(""); }
    if (node.localName === "t") { offset += node.text.length; paragraphs[paragraph] += node.text; }
    if (node.localName === "bookmarkStart" || node.localName === "bookmarkEnd") {
      assert.notEqual(parent?.localName, "r", "bookmark markers must be outside text runs");
      const id = attribute(node, "id");
      assert.ok(id !== undefined && Number.isSafeInteger(Number(id)) && Number(id) >= 0);
      if (node.localName === "bookmarkStart") {
        assert.ok(!marks.has(id), "bookmark IDs must be unique across the document");
        const name = attribute(node, "name");
        assert.ok(name);
        marks.set(id, {name, start: {paragraph, offset}});
      } else {
        const mark = marks.get(id);
        assert.ok(mark, "each end must match a start");
        assert.equal(mark.end, undefined, "each start must have just one end");
        mark.end = {paragraph, offset};
      }
    }
    assert.notEqual(node.localName, "hyperlink", "bookmarks must not become hyperlinks");
    for (const child of node.children) walk(child, node);
  };
  walk(document);
  for (const mark of marks.values()) assert.ok(mark.end, "each start must have an end");
  return {paragraphs, bookmarks: [...marks.values()]};
}
async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.docx"]);
    return inspect(parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml"))));
  } finally { await fs.destroy(); }
}
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
// Exact inputs and compact point/range positions recorded with LibreOffice WASM 2.7.2.
for (const expected of reference.cases) it(`retains ODT bookmark positions (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-bookmarks/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(await convert(input), {paragraphs: reference.paragraphs, bookmarks: expected.bookmarks});
});
it("pairs distinct, overlapping bookmarks across paragraphs and nested spans through the file API", async () => {
  const input = document('<text:p>A<text:bookmark-start text:name="Outer"/><text:span>B<text:bookmark text:name="Point"/>C<text:bookmark-start text:name="Cross"/>D</text:span><text:bookmark-end text:name="Outer"/>E</text:p><text:p>F<text:bookmark-end text:name="Cross"/>G</text:p><text:p><text:bookmark text:name="Empty"/></text:p>');
  assert.deepEqual(await convert(input, true), {paragraphs: ["ABCDE", "FG", ""], bookmarks: [
    {name: "Outer", start: {paragraph: 0, offset: 1}, end: {paragraph: 0, offset: 4}},
    {name: "Point", start: {paragraph: 0, offset: 2}, end: {paragraph: 0, offset: 2}},
    {name: "Cross", start: {paragraph: 0, offset: 3}, end: {paragraph: 1, offset: 1}},
    {name: "Empty", start: {paragraph: 2, offset: 0}, end: {paragraph: 2, offset: 0}}
  ]});
});
const longName = "é".repeat(17000) + '&amp;"<';
const escapedName = longName.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const longDocument = () => document(`<text:p>Before<text:bookmark-start text:name="${escapedName}"/>Anchor<text:bookmark-end text:name="${escapedName}"/>After</text:p>`);
it("streams and matches long UTF-8 names without truncation or repeated entity decoding", async () => {
  assert.deepEqual(await convert(longDocument()), {paragraphs: ["BeforeAnchorAfter"], bookmarks: [
    {name: longName, start: {paragraph: 0, offset: 6}, end: {paragraph: 0, offset: 12}}
  ]});
});
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source, existing output and cleanup on bookmark ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel bookmark conversion");
  const input = longDocument(), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
