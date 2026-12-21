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
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-footnote/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; paragraphs: string[]; references: {paragraph: number; offset: number; text: string}[]}[];
};
function inspect(bytes: Uint8Array) {
  const entries = readZipArchiveEntries(bytes), decoder = new TextDecoder();
  const root = (name: string) => parseXml(decoder.decode(entries.get(name)));
  const paragraphs: string[] = [], references: {paragraph: number; offset: number; text: string}[] = [];
  const notes = entries.has("word/footnotes.xml") ? root("word/footnotes.xml").children.filter(n => !attribute(n, "type")) : [];
  const ids = new Set<string>();
  const text = (node: XmlElement): string => node.localName === "t" ? node.text : node.children.map(text).join("");
  const walk = (node: XmlElement) => {
    if (node.localName === "p") paragraphs.push("");
    if (node.localName === "t") paragraphs[paragraphs.length - 1] += node.text;
    if (node.localName === "footnoteReference") {
      const id = attribute(node, "id")!;
      assert.ok(!ids.has(id), "each note gets a distinct reference"); ids.add(id);
      assert.equal(attribute(node, "customMarkFollows"), undefined, "automatic numbering ignores the cached citation");
      const matches = notes.filter(n => attribute(n, "id") === id);
      assert.equal(matches.length, 1, "reference resolves to exactly one editable footnote");
      const note = matches[0]!;
      let markers = 0;
      const count = (n: XmlElement) => { if (n.localName === "footnoteRef") markers++; n.children.forEach(count); };
      count(note); assert.equal(markers, 1);
      references.push({paragraph: paragraphs.length - 1, offset: paragraphs.at(-1)!.length, text: text(note)});
    }
    assert.notEqual(node.localName, "endnoteReference");
    node.children.forEach(walk);
  };
  walk(root("word/document.xml"));
  assert.equal(notes.length, references.length, "no detached notes");
  const relations = entries.has("word/_rels/document.xml.rels") ? root("word/_rels/document.xml.rels").children.filter(n => attribute(n, "Type")?.endsWith("/footnotes")) : [];
  const types = root("[Content_Types].xml").children.filter(n => attribute(n, "PartName") === "/word/footnotes.xml");
  assert.equal(relations.length, Number(references.length > 0));
  assert.equal(types.length, Number(references.length > 0));
  if (references.length) {
    assert.equal(attribute(relations[0]!, "Target"), "footnotes.xml");
    assert.equal(attribute(types[0]!, "ContentType"), "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml");
  } else assert.equal(entries.has("word/footnotes.xml"), false);
  assert.equal(entries.has("word/endnotes.xml"), false);
  return {paragraphs, references};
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
// Original inputs and compact semantics recorded from LibreOffice WASM 2.7.2 saves.
for (const expected of reference.cases) it(`preserves editable ODT footnotes and surrounding body (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-footnote/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(await convert(input), {paragraphs: expected.paragraphs, references: expected.references});
});
const noteText = "é & <detail> ".repeat(1500);
function document() {
  const note = (id: string, body: string) => `<text:note text:id="${id}" text:note-class="footnote"><text:note-citation>stale-99</text:note-citation><text:note-body><text:p>${body}</text:p><text:p>Second paragraph.</text:p></text:note-body></text:note>`;
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Before${note("a", noteText.replaceAll("&", "&amp;").replaceAll("<", "&lt;"))} between${note("b", "Next note.")} after.</text:p></office:text></office:body></office:document-content>`)});
}
it("streams multiple unstyled notes without stale citations through the file API", async () => {
  assert.deepEqual(await convert(document(), true), {paragraphs: ["Before between after."], references: [
    {paragraph: 0, offset: 6, text: noteText + "Second paragraph."},
    {paragraph: 0, offset: 14, text: "Next note.Second paragraph."}
  ]});
});
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source, existing output and cleanup on footnote ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel footnote conversion");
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
