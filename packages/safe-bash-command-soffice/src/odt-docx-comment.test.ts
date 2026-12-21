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
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-comment/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; paragraphs: string[]; markers: {kind: string; paragraph: number; offset: number; id: string}[]; comments: {id: string; author: string; date: string; text: string}[]}[];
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
  const markers: {kind: string; paragraph: number; offset: number; id: string}[] = [];
  for (const [paragraph, node] of paragraphs.entries()) {
    let offset = 0;
    for (const n of elements(node)) {
      if (n.localName === "t") offset += n.text.length;
      if (["commentRangeStart", "commentRangeEnd", "commentReference"].includes(n.localName)) markers.push({kind: n.localName, paragraph, offset, id: attribute(n, "id")!});
    }
  }
  const relationships = xml("word/_rels/document.xml.rels").children.filter(n => attribute(n, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments");
  const types = xml("[Content_Types].xml").children.filter(n => attribute(n, "PartName") === "/word/comments.xml");
  if (!markers.length) {
    assert.equal(parts.has("word/comments.xml"), false);
    assert.deepEqual(relationships, []);
    assert.deepEqual(types, []);
    return {paragraphs: paragraphs.map(text), markers, comments: []};
  }
  assert.equal(relationships.length, 1);
  assert.equal(attribute(relationships[0]!, "Target"), "comments.xml");
  assert.equal(types.length, 1);
  assert.equal(attribute(types[0]!, "ContentType"), "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml");
  const comments = xml("word/comments.xml").children.map(n => ({id: attribute(n, "id"), author: attribute(n, "author"), date: attribute(n, "date"), text: text(n)}));
  assert.deepEqual(comments.map(n => n.id), markers.filter(n => n.kind === "commentReference").map(n => n.id));
  return {paragraphs: paragraphs.map(text), markers, comments};
}
// Exact ODT inputs and compact semantic expectations from the saved WASM DOCX.
for (const expected of reference.cases) it(`preserves an editable ODT comment (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-comment/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(inspect(await convert(input)), {paragraphs: expected.paragraphs, markers: expected.markers, comments: expected.comments});
});

it("keeps independent comment ranges across paragraphs without paragraph styles", async () => {
  const note = (name: string, body: string) => `<office:annotation office:name="${name}"><dc:creator>A &amp; B &quot;C&quot;</dc:creator><dc:date>2020-01-02T04:04:05+01:00</dc:date><text:p>${body}</text:p><text:p>Second paragraph</text:p></office:annotation>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office><text:p>A${note("first", "First &amp; detail")}B</text:p><text:p>C<office:annotation-end office:name="first"/>D${note("second", "Second")}E<office:annotation-end office:name="second"/>F</text:p></office>`)});
  assert.deepEqual(inspect(await convert(input, true)), {
    paragraphs: ["AB", "CDEF"],
    markers: [
      {kind: "commentRangeStart", paragraph: 0, offset: 1, id: "0"},
      {kind: "commentRangeEnd", paragraph: 1, offset: 1, id: "0"},
      {kind: "commentReference", paragraph: 1, offset: 1, id: "0"},
      {kind: "commentRangeStart", paragraph: 1, offset: 2, id: "1"},
      {kind: "commentRangeEnd", paragraph: 1, offset: 3, id: "1"},
      {kind: "commentReference", paragraph: 1, offset: 3, id: "1"}
    ],
    comments: ["First & detail", "Second"].map((body, id) => ({id: String(id), author: 'A & B "C"', date: "2020-01-02T03:04:05Z", text: body + "Second paragraph"}))
  });
});

it("retains a named point comment without leaving an unmatched range", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode('<office><text:p>Before<office:annotation office:name="point"><text:p>Detail</text:p></office:annotation> after</text:p></office>')});
  const parts = await convert(input);
  const document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
  const bodyRuns = [...elements(document)].filter(n => n.localName === "r" && n.children.some(c => c.localName === "t"));
  assert.deepEqual(bodyRuns[1]!.children.find(n => n.localName === "rPr"), bodyRuns[0]!.children.find(n => n.localName === "rPr"));
  assert.deepEqual(inspect(parts), {
    paragraphs: ["Before after"], markers: [{kind: "commentReference", paragraph: 0, offset: 6, id: "0"}],
    comments: [{id: "0", author: undefined, date: undefined, text: "Detail"}]
  });
});

const longText = "é &lt;detail&gt; &amp; ".repeat(1500);
const longComment = () => createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office><text:p>Before<office:annotation office:name="long"><dc:creator>${longText}</dc:creator><text:p>${longText}</text:p></office:annotation>Anchor<office:annotation-end office:name="long"/> after</text:p></office>`)});
it("streams comment text and author across storage pages", async () => {
  const result = inspect(await convert(longComment(), true));
  assert.deepEqual(result.paragraphs, ["BeforeAnchor after"]);
  assert.equal(result.comments[0]!.text, "é <detail> & ".repeat(1500));
  assert.equal(result.comments[0]!.author, "é <detail> & ".repeat(1500).trimEnd());
});
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source, existing output and cleanup on comment ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel comment conversion");
  const input = longComment(), previous = new TextEncoder().encode("previous output");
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
