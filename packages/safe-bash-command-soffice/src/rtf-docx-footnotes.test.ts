import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-docx-footnotes.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const xml = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)));
  const doc = xml("word/document.xml");
  const anchors = [...elements(doc)].filter(n => n.name === "w:footnoteReference");
  for (const run of [...elements(doc)].filter(n => n.name === "w:r" && n.children.some(child => child.name === "w:footnoteReference")))
    assert.deepEqual(run.children.filter(n => n.name !== "w:rPr").map(n => n.name), ["w:footnoteReference"], "automatic references own a run; following text must not become a custom label on reread");
  const text = (p: XmlElement) => [...elements(p)].map(n => n.name === "w:t" ? n.text : n.name === "w:footnoteReference" ? "[NOTE]" : n.name === "w:tab" ? "\t" : n.name === "w:br" ? "\n" : "").join("");
  const body = [...elements(doc.children.find(n => n.name === "w:body")!)].filter(n => n.name === "w:p").map(text);
  if (!anchors.length) {assert.equal(parts.has("word/footnotes.xml"), false); return {body, notes: []};}
  const notes = xml("word/footnotes.xml").children.filter(n => !attr(n, "w:type"));
  assert.equal(notes.length, anchors.length, "no orphan or duplicate notes");
  assert.equal(new Set(anchors.map(n => attr(n, "w:id"))).size, anchors.length);
  const rels = xml("word/_rels/document.xml.rels").children.filter(n => attr(n, "Type")?.endsWith("/footnotes"));
  assert.equal(rels.length, 1);
  assert.equal(attr(rels[0]!, "Target"), "footnotes.xml");
  const type = xml("[Content_Types].xml").children.find(n => attr(n, "PartName") === "/word/footnotes.xml")!;
  assert.equal(attr(type, "ContentType"), "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml");
  return {body, notes: anchors.map(anchor => {
    const note = notes.find(n => attr(n, "w:id") === attr(anchor, "w:id"))!;
    assert.ok(note, "reference resolves to its note");
    assert.equal([...elements(note)].filter(n => n.name === "w:footnoteRef").length, 1);
    return note.children.filter(n => n.name === "w:p").map(text);
  })};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

it("keeps note parts and numbering separate across a file conversion batch", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const samples = recorded.records.filter(sample => ["footnote-pair", "none-plain", "footnote-starred"].includes(sample.name));
    for (const sample of samples) await writeFuseFile(fs, `/${sample.name}.rtf`, encode(sample.rtf));
    assert.equal((await runSofficeFileCli(["--convert-to", "docx", ...samples.map(sample => `/${sample.name}.rtf`)], {filesystem: fs, ...sinks})).exitCode, 0);
    for (const sample of samples) assert.deepEqual(inspect(await readFuseFile(fs, `/${sample.name}.docx`)), {body: sample.body, notes: sample.notes});
  } finally {await fs.destroy();}
});

for (const rtf of ["{\\rtf1 A{\\footnote Note", "{\\rtf1 A{\\footnote Note{\\footnote Nested}}}"])
it("rejects malformed footnotes without replacing the destination", async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(rtf), saved = encode("saved output");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, stdout: sinks.stdout, stderr: {async write() {}}});
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync", "command", "async"] as const)
for (const sample of recorded.records.filter(sample => route === "file" || route === "sync" || sample.name === "footnote-pair"))
it(`preserves recorded RTF footnote bindings: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual(inspect(buffered ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), {body: sample.body, notes: sample.notes});
    assert.deepEqual(buffered ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const)
for (const sample of [
  {name: "empty", rtf: "{\\rtf1 A{\\super\\chftn{\\*\\footnote\\chftn}}B}", body: ["A[NOTE]B"], notes: [[""]]},
  {name: "paragraphs", rtf: "{\\rtf1 A{\\chftn{\\footnote\\chftn One\\par\\par Two\\line lines\\tab end\\par}}B}", body: ["A[NOTE]B"], notes: [["One", "", "Two\nlines\tend"]]},
  {name: "Unicode and escaping", rtf: "{\\rtf1 A{\\chftn{\\footnote\\chftn " + "&".repeat(1023) + "\\u-10179?{\\u-8704?}\\u30028? <xml>}}B}", body: ["A[NOTE]B"], notes: [["&".repeat(1023) + "😀界 <xml>"]]},
  {name: "hidden destination", rtf: "{\\rtf1 A{\\*\\unknown{\\footnote secret}}B}", body: ["AB"], notes: []},
  {name: "endnote exclusion", rtf: "{\\rtf1 A{\\chftn{\\*\\footnote\\ftnalt\\chftn Endnote}}B}", body: ["AB"], notes: []},
  {name: "table anchor", rtf: "{\\rtf1\\trowd\\cellx3000 A{\\chftn{\\footnote\\chftn Note}}B\\cell\\row}", body: ["A[NOTE]B"], notes: [["Note"]]}
]) it(`keeps RTF note substreams isolated: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), {body: sample.body, notes: sample.notes});
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel import", "cancel serialization", "publish"] as const)
it(`bounds RTF footnote storage and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode("{\\rtf1 A{\\chftn{\\footnote\\chftn " + "&".repeat(32768) + "}}B}"), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let documentStarted = false, imported = false, serialized = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); await this.prepare();
    const text = new TextDecoder().decode(bytes);
    if (text.includes("<w:document")) documentStarted = true;
    if (text.includes("<w:footnotes")) {
      if (documentStarted) {serialized = true; if (mode === "cancel serialization") controller.abort(failure);}
      else {imported = true; if (mode === "cancel import") controller.abort(failure);}
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(backing, "/input.docx")), {body: ["A[NOTE]B"], notes: [["&".repeat(32768)]]});
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(imported, mode !== "input limit");
  assert.equal(serialized, !["input limit", "cancel import"].includes(mode));
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});
