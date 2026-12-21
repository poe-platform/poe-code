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
interface Link { paragraph: number; offset: number; text: string; anchor: string | null; target: string | null }
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-internal-link/reference.json", import.meta.url), "utf8")) as {
  paragraphs: string[]; bookmark: {name: string; paragraph: number; offset: number};
  cases: {id: string; sha256: string; links: Link[]}[];
};
function inspect(bytes: Uint8Array) {
  const entries = readZipArchiveEntries(bytes), decoder = new TextDecoder();
  const relationships = entries.get("word/_rels/document.xml.rels");
  const external = relationships ? parseXml(decoder.decode(relationships)).children.filter(node => attribute(node, "Type")?.endsWith("/hyperlink")) : [];
  const links: Link[] = [], paragraphs: string[] = [], bookmarks: typeof reference.bookmark[] = [];
  let paragraph = -1, offset = 0, pageBreaks = 0;
  const walk = (node: XmlElement) => {
    if (node.localName === "p") { paragraph++; offset = 0; paragraphs.push(""); }
    if (node.localName === "t") { paragraphs[paragraph] += node.text; offset += node.text.length; }
    if (node.localName === "pageBreakBefore") pageBreaks++;
    if (node.localName === "bookmarkStart") bookmarks.push({name: attribute(node, "name")!, paragraph, offset});
    const link = node.localName === "hyperlink" ? {paragraph, offset, text: "", anchor: attribute(node, "anchor") ?? null, target: null} as Link : undefined;
    if (link) {
      const id = attribute(node, "id");
      if (link.anchor !== null) assert.equal(id, undefined, "internal anchors must not reference external relationships");
      if (id) {
        const relationship = external.find(entry => attribute(entry, "Id") === id);
        assert.ok(relationship);
        assert.equal(attribute(relationship, "TargetMode"), "External");
        link.target = attribute(relationship, "Target")!;
      }
      links.push(link);
    }
    for (const child of node.children) walk(child);
    if (link) link.text = paragraphs[paragraph]!.slice(link.offset, offset);
  };
  walk(parseXml(decoder.decode(entries.get("word/document.xml"))));
  assert.equal(external.length, links.filter(link => link.target !== null).length, "no unused external hyperlinks");
  return {paragraphs, bookmarks, links, pageBreaks};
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
    return inspect(await readFuseFile(fs, "/output/input.docx"));
  } finally { await fs.destroy(); }
}
// Exact source files and compact hyperlink positions recorded with LibreOffice WASM 2.7.2.
for (const expected of reference.cases) it(`retains ODT internal/external/plain link semantics (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-internal-link/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(await convert(input), {paragraphs: reference.paragraphs, bookmarks: [reference.bookmark], links: expected.links, pageBreaks: 1});
});
const longName = "é".repeat(17000) + '&amp;"<';
const escapedName = longName.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
function document() {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p>Before <text:a xlink:href="#${escapedName}"><text:span>Jump</text:span></text:a><text:a xlink:href="#unused"/><text:a xlink:href=""> plain </text:a><text:a xlink:href="https://example.com/?a=1&amp;b=2">external</text:a></text:p><text:p><text:bookmark text:name="${escapedName}"/>Destination</text:p></office:text></office:body></office:document-content>`)});
}
it("streams long UTF-8 anchor names and escapes them once through the file API", async () => {
  assert.deepEqual(await convert(document(), true), {
    paragraphs: ["Before Jump plain external", "Destination"], bookmarks: [{name: longName, paragraph: 1, offset: 0}], pageBreaks: 0,
    links: [{paragraph: 0, offset: 7, text: "Jump", anchor: longName, target: null}, {paragraph: 0, offset: 18, text: "external", anchor: null, target: "https://example.com/?a=1&b=2"}]
  });
});
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source, existing output and cleanup on hyperlink ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel hyperlink conversion");
  const input = document(), previous = encode("previous output");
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
