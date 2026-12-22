import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/html-docx-endnotes/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attribute = (node: XmlElement, name: string) => node.attributes.find(value => value.localName === name)?.value;
function inspect(output: Uint8Array) {
  const entries = readZipArchiveEntries(output);
  const document = [...elements(parseXml(decode(entries.get("word/document.xml"))))];
  assert.equal(document.filter(node => node.localName === "footnoteReference").length, 0);
  assert.equal(entries.has("word/footnotes.xml"), false);
  const notes = new Map<string, string>();
  if (entries.has("word/endnotes.xml")) {
    for (const note of parseXml(decode(entries.get("word/endnotes.xml"))).children) {
      if (attribute(note, "type")) continue;
      assert.equal(note.localName, "endnote");
      const nodes = [...elements(note)], id = attribute(note, "id")!;
      assert.equal(notes.has(id), false);
      assert.equal(nodes.filter(node => node.localName === "endnoteRef").length, 1);
      notes.set(id, nodes.filter(node => node.localName === "t").map(node => node.text).join(""));
    }
    const relationships = parseXml(decode(entries.get("word/_rels/document.xml.rels"))).children;
    assert.equal(relationships.filter(node => attribute(node, "Type")?.endsWith("/endnotes") && attribute(node, "Target") === "endnotes.xml").length, 1);
    const types = parseXml(decode(entries.get("[Content_Types].xml"))).children;
    assert.ok(types.some(node => attribute(node, "PartName") === "/word/endnotes.xml"
      && attribute(node, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"));
  }
  const paragraphs: string[] = [], anchors: {paragraph: number; offset: number; text: string}[] = [], ids: string[] = [];
  for (const p of document.filter(node => node.localName === "p")) {
    let text = "";
    for (const node of elements(p)) {
      if (node.localName === "t") text += node.text;
      if (node.localName === "endnoteReference") {
        const id = attribute(node, "id")!;
        assert.ok(notes.has(id), "anchor resolves to an editable endnote");
        anchors.push({paragraph: paragraphs.length, offset: text.length, text: notes.get(id)!}); ids.push(id);
      }
    }
    paragraphs.push(text);
  }
  assert.equal(new Set(ids).size, notes.size);
  assert.equal(ids.length, notes.size);
  return {paragraphs: paragraphs.filter(Boolean), anchors};
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    return route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 HTML imports. Compare bound
// note text and anchor positions; numeric IDs and empty layout paragraphs may differ.
for (const reference of references) it(`imports linked HTML endnotes: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/html-docx-endnotes/${reference.name}.html`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  assert.deepEqual(inspect(await convert(input, "sync")), {paragraphs: reference.paragraphs.filter(Boolean), anchors: reference.anchors});
});

for (const route of ["command", "async", "file"] as const) it(`imports paired HTML endnotes through the ${route} API`, async () => {
  const reference = references.find(value => value.name === "endnote-pair")!;
  const input = new Uint8Array(readFileSync(new URL("./fixtures/html-docx-endnotes/endnote-pair.html", import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route)), {paragraphs: reference.paragraphs, anchors: reference.anchors});
});

it("binds HTML endnotes in reference order and retains separate body paragraphs", async () => {
  const input = encode('<p>A<a class="sdendnoteanc" name="sdendnote42anc" href="#sdendnote42sym">i</a>' +
    'B<a class="sdendnoteanc" name="sdendnote7anc" href="#sdendnote7sym">ii</a>C</p>' +
    '<div id="sdendnote7"><p><a class="sdendnotesym" name="sdendnote7sym" href="#sdendnote7anc">ii</a>Second.</p></div>' +
    '<div id="sdendnote42"><p><a class="sdendnotesym" name="sdendnote42sym" href="#sdendnote42anc">i</a>First &amp; &lt;note&gt; 🚀.</p><p>Last.</p></div>');
  const output = await convert(input, "sync");
  assert.deepEqual(inspect(output), {paragraphs: ["ABC"], anchors: [
    {paragraph: 0, offset: 1, text: "First & <note> 🚀.Last."}, {paragraph: 0, offset: 2, text: "Second."}
  ]});
  const notes = parseXml(decode(readZipArchiveEntries(output).get("word/endnotes.xml"))).children.filter(node => !attribute(node, "type"));
  assert.equal(notes.find(note => [...elements(note)].some(node => node.text === "Last."))!.children.filter(node => node.localName === "p").length, 2);
});

it("keeps mixed HTML footnotes and endnotes in their own DOCX parts", async () => {
  const input = encode('<p>A<a class="sdendnoteanc" name="sdendnote1anc" href="#sdendnote1sym">i</a>' +
    'B<a class="sdfootnoteanc" name="sdfootnote1anc" href="#sdfootnote1sym">1</a>C</p>' +
    '<div id="sdfootnote1"><p><a class="sdfootnotesym" name="sdfootnote1sym" href="#sdfootnote1anc">1</a>Foot.</p></div>' +
    '<div id="sdendnote1"><p><a class="sdendnotesym" name="sdendnote1sym" href="#sdendnote1anc">i</a>End.</p></div>');
  const entries = readZipArchiveEntries(await convert(input, "sync"));
  const nodes = [...elements(parseXml(decode(entries.get("word/document.xml"))))];
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "ABC");
  assert.deepEqual(nodes.filter(node => node.localName.endsWith("noteReference")).map(node => {
    const kind = node.localName === "endnoteReference" ? "endnote" : "footnote";
    const note = parseXml(decode(entries.get(`word/${kind}s.xml`))).children.find(note => attribute(note, "id") === attribute(node, "id"))!;
    return [kind, [...elements(note)].filter(node => node.localName === "t").map(node => node.text).join("")];
  }), [["endnote", "End."], ["footnote", "Foot."]]);
});

it("retains an HTML endnote spanning storage pages", async () => {
  const text = "a".repeat(17000) + "🚀<&";
  const input = encode('<p>A<a class="sdendnoteanc" name="sdendnote42anc" href="#sdendnote42sym">i</a>B</p>' +
    '<div id="sdendnote42"><p><a class="sdendnotesym" name="sdendnote42sym" href="#sdendnote42anc">i</a>' +
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;") + '</p></div>');
  assert.deepEqual(inspect(await convert(input, "file")), {paragraphs: ["AB"], anchors: [{paragraph: 0, offset: 1, text}]});
});

for (const failure of ["cancel", "storage", "input limit", "output limit"] as const) it(`keeps HTML endnote output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), error = new Error(`${failure} endnote`);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/html-docx-endnotes/endnote-pair.html", import.meta.url)));
  const saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release;
  let converted = false, writing = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);},
    async writeChild(...args: Parameters<NonNullable<typeof fs.writeChild>>) {
      writing = true;
      if (failure === "storage") throw error;
      return fs.writeChild!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.docx", saved);
    const run = runSofficeFileCli(["--convert-to", "docx", "/input.html"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {converted = true; if (failure === "cancel") controller.abort(error);}}, stderr: {async write() {}}});
    await assert.rejects(run, reason => failure.endsWith("limit") ? reason instanceof RangeError : reason === error);
    if (failure === "cancel" || failure === "storage") assert.ok(converted);
    if (failure === "storage") assert.ok(writing);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
