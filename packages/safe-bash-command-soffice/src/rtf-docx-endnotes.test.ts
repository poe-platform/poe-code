import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-docx-endnotes/expected.json" with {type: "json"};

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
  return {paragraphs, anchors};
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare linked note bodies
// and body positions; numeric IDs may be normalized. No live oracle is needed.
for (const route of ["command", "sync"] as const) for (const reference of references)
it(`imports linked RTF endnotes: ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-endnotes/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  assert.deepEqual(inspect(await convert(input, route)), {paragraphs: reference.paragraphs, anchors: reference.anchors});
});

for (const route of ["async", "file"] as const) it(`imports distinct endnotes through the ${route} API`, async () => {
  const reference = references.find(value => value.name === "endnote-pair")!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-endnotes/${reference.name}.rtf`, import.meta.url)));
  assert.deepEqual(inspect(await convert(input, route)), {paragraphs: reference.paragraphs, anchors: reference.anchors});
});

for (const route of ["command", "sync"] as const) it(`keeps endnote Unicode and paragraph content across storage pages (${route})`, async () => {
  const content = "a".repeat(17000) + "🚀<&";
  const input = encode(String.raw`{\rtf1 Before \chftn{\*\footnote\ftnalt \chftn ${"a".repeat(17000)}\u-10179?\u-8576?<&\par Second.}after.}`);
  assert.deepEqual(inspect(await convert(input, route)), {paragraphs: ["Before after."], anchors: [{paragraph: 0, offset: 7, text: content + "Second."}]});
});

for (const route of ["command", "sync"] as const) it(`keeps alternating footnotes and endnotes in their own parts (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 A\chftn{\*\footnote\ftnalt \chftn End one.}B\chftn{\footnote \chftn Foot.}C\chftn{\footnote\ftnalt \chftn End two.}D}`);
  const entries = readZipArchiveEntries(await convert(input, route));
  const nodes = [...elements(parseXml(decode(entries.get("word/document.xml"))))];
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "ABCD");
  const anchors = nodes.filter(node => node.localName.endsWith("noteReference"));
  assert.deepEqual(anchors.map(node => node.localName), ["endnoteReference", "footnoteReference", "endnoteReference"]);
  assert.deepEqual(anchors.map(anchor => {
    const kind = anchor.localName === "endnoteReference" ? "endnote" : "footnote";
    const notes = parseXml(decode(entries.get(`word/${kind}s.xml`))).children.filter(node => !attribute(node, "type"));
    assert.equal(notes.length, kind === "endnote" ? 2 : 1);
    const note = notes.find(node => attribute(node, "id") === attribute(anchor, "id"))!;
    assert.ok(note);
    return [...elements(note)].filter(node => node.localName === "t").map(node => node.text).join("");
  }), ["End one.", "Foot.", "End two."]);
});

for (const route of ["command", "sync"] as const) for (const sample of [
  {name: "empty", rtf: String.raw`{\rtf1 A\chftn{\*\footnote\ftnalt\chftn}B}`, text: ""},
  {name: "table cell", rtf: String.raw`{\rtf1\trowd\cellx3000 A\chftn{\footnote\ftnalt\chftn Note}B\cell\row}`, text: "Note"}
]) it(`retains an editable endnote in ${sample.name} (${route})`, async () => {
  assert.deepEqual(inspect(await convert(encode(sample.rtf), route)), {paragraphs: ["AB"], anchors: [{paragraph: 0, offset: 1, text: sample.text}]});
});

for (const failure of ["cancel", "storage", "input limit", "output limit"] as const) it(`keeps endnote output atomic on ${failure} and releases scratch files`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), error = new Error(`${failure} endnote`);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-endnotes/endnote-pair.rtf", import.meta.url)));
  const saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  let serialized = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:endnoteRef/>")) {
      serialized = true;
      if (failure === "storage") throw error;
      if (failure === "cancel") controller.abort(error);
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    const run = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage") assert.equal((await run).exitCode, 1);
    else await assert.rejects(run, reason => failure.endsWith("limit") ? reason instanceof RangeError : reason === error);
    if (failure === "cancel" || failure === "storage") assert.ok(serialized);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
