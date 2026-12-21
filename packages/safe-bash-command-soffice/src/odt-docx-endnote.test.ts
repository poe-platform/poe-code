import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const text = (node: XmlElement) => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("");
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-endnote/reference.json", import.meta.url), "utf8")) as {
  numberFormat: string;
  cases: {id: string; sha256: string; paragraphs: string[]; anchors: {paragraph: number; offset: number}[]; notes: string[]}[];
};
async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.docx"]);
    return readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
  } finally { await fs.destroy(); }
}
function inspect(parts: Map<string, Uint8Array>) {
  const xml = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)));
  const document = xml("word/document.xml");
  const paragraphs = document.children.find(n => n.localName === "body")!.children.filter(n => n.localName === "p");
  const anchors: {paragraph: number; offset: number}[] = [], ids: string[] = [];
  for (const [paragraph, node] of paragraphs.entries()) {
    let offset = 0;
    for (const n of elements(node)) {
      if (n.localName === "t") offset += n.text.length;
      if (n.localName === "endnoteReference") { assert.equal(attribute(n, "customMarkFollows"), undefined); anchors.push({paragraph, offset}); ids.push(attribute(n, "id")!); }
    }
  }
  assert.equal([...elements(document)].filter(n => n.localName === "footnoteReference").length, 0);
  if (!ids.length) {
    assert.equal(parts.has("word/endnotes.xml"), false);
    assert.equal(parts.has("word/footnotes.xml"), false);
    return {paragraphs: paragraphs.map(text), anchors, notes: []};
  }
  const notes = xml("word/endnotes.xml").children.filter(n => n.localName === "endnote" && !attribute(n, "type"));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(notes.map(n => attribute(n, "id")), ids);
  assert.deepEqual(notes.map(n => [...elements(n)].filter(e => e.localName === "endnoteRef").length), ids.map(() => 1));
  assert.ok(xml("word/_rels/document.xml.rels").children.some(n => attribute(n, "Target") === "endnotes.xml" && attribute(n, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes"));
  assert.ok(xml("[Content_Types].xml").children.some(n => attribute(n, "PartName") === "/word/endnotes.xml" && attribute(n, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"));
  const properties = [...elements(xml("word/settings.xml"))].find(n => n.localName === "endnotePr")!;
  assert.equal(attribute(properties.children.find(n => n.localName === "numFmt")!, "val"), reference.numberFormat);
  return {paragraphs: paragraphs.map(text), anchors, notes: notes.map(text)};
}
// Exact ODT inputs and compact semantic expectations from the saved WASM DOCX.
for (const expected of reference.cases) it(`preserves an editable ODT endnote (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-endnote/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(inspect(await convert(input)), {paragraphs: expected.paragraphs, anchors: expected.anchors, notes: expected.notes});
});

it("streams distinct endnotes and ignores stale citations without paragraph styles", async () => {
  const detail = "First & detail ".repeat(1500);
  const note = (body: string) => `<text:note text:id="arbitrary" text:note-class="endnote"><text:note-citation>99</text:note-citation><text:note-body><text:p>${body}</text:p></text:note-body></text:note>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office><text:p>A${note(detail.replaceAll("&", "&amp;"))}B${note("Second")}C</text:p><text:p>End</text:p></office>`)});
  assert.deepEqual(inspect(await convert(input, true)), {paragraphs: ["ABC", "End"], anchors: [{paragraph: 0, offset: 1}, {paragraph: 0, offset: 2}], notes: [detail, "Second"]});
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves source, output and cleanup on endnote ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel endnote conversion");
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-endnote/arial-endnote.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous output");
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

it("keeps footnotes and endnotes in their own parts", async () => {
  const note = (kind: string) => `<text:note text:note-class="${kind}"><text:note-citation>99</text:note-citation><text:note-body><text:p>${kind} detail.</text:p><text:p>More.</text:p></text:note-body></text:note>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office><text:p>A${note("endnote")}B${note("footnote")}C</text:p></office>`)});
  const parts = await convert(input), xml = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)));
  assert.equal(text(xml("word/document.xml")), "ABC");
  for (const kind of ["endnote", "footnote"]) {
    const anchor = [...elements(xml("word/document.xml"))].filter(n => n.localName === `${kind}Reference`);
    assert.equal(anchor.length, 1);
    const notes = xml(`word/${kind}s.xml`).children.filter(n => !attribute(n, "type"));
    assert.equal(notes.length, 1);
    assert.equal(attribute(notes[0]!, "id"), attribute(anchor[0]!, "id"));
    assert.equal(text(notes[0]!), `${kind} detail.More.`);
    assert.equal([...elements(notes[0]!)].filter(n => n.localName === `${kind}Ref`).length, 1);
  }
});
