import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-endnote-pictures/${mode}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "frame") return "[image]";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0
// WASM ODT exports retain these paragraphs and the original 80x40 RGBA PNG.
// The authored 48x24 pt frame is rounded to 0.6665in x 0.3335in by Writer.
const paragraphs: Record<string, string[]> = {
  inline: [" Note before [image] Note after"],
  paragraph: [" Note before ", "[image]", " Note after"],
  "image-only": ["[image]"],
  plain: [" Note before Plain control Note after"]
};
function inspect(output: Uint8Array, input: Uint8Array, mode: string) {
  const parts = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const notes = nodes.filter(node => node.localName === "note");
  assert.equal(notes.length, 1);
  const note = notes[0]!;
  assert.equal(attr(note, "note-class"), "endnote");
  assert.ok(attr(note, "id"));
  assert.equal(text(note.children[0]!), "1");
  assert.deepEqual(note.children[1]!.children.map(text), paragraphs[mode]);
  const body = nodes.find(node => node.localName === "text")!;
  assert.ok([...elements(body.children[0]!)].includes(note));
  assert.equal(text(body), "Body before 1" + paragraphs[mode]!.join("") + " Body after");
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, mode === "plain" ? 0 : 1);
  if (mode === "plain") return;
  const frame = frames[0]!;
  assert.ok([...elements(note.children[1]!)].includes(frame));
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(attr(frame, "width"), "48pt");
  assert.equal(attr(frame, "height"), "24pt");
  const image = frame.children.find(node => node.localName === "image")!, path = attr(image, "href")!;
  assert.deepEqual(parts.get(path), readZipArchiveEntries(input).get("word/media/image1.png"));
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  assert.equal(attr(manifest.find(node => attr(node, "full-path") === path)!, "media-type"), "image/png");
}

for (const mode of Object.keys(paragraphs)) it(`retains an editable endnote PNG (${mode})`, async () => {
  const input = fixture(mode), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    inspect(await readFuseFile(fs, "/source.odt"), input, mode);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  } finally {await fs.destroy();}
});

it("retains endnote pictures through the async API", async () => {
  const input = fixture("inline"), original = input.slice(), files = new Map([["/source.docx", input]]);
  const args = ["--convert-to", "odt", "/source.docx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, "inline");
  assert.deepEqual(input, original);
});

it("keeps the synchronous ODT rejection atomic", () => {
  const input = fixture("inline"), files = new Map([["/source.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ODT conversion requires the asynchronous runSofficeCli API"));
  assert.deepEqual([...files.keys()], ["/source.docx"]);
});

it("keeps an ordinary body picture", async () => {
  const input = fixture("body"), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
  assert.equal(nodes.filter(node => node.localName === "note").length, 0);
  const image = nodes.find(node => node.localName === "image")!;
  assert.deepEqual(parts.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/image1.png"));
});

for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`keeps endnote picture output atomic (${mode})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = fixture("inline"), handles = new Set<unknown>();
  let chunks = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<draw:image")) {reached = true; if (mode === "storage") throw failure;}
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);},
    async publish(parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) {
      if (mode === "publish") throw failure;
      return fs.publish!(parent, name, (async function* () {
        for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); if (mode === "cancel") controller.abort(failure); yield bytes;}
      })(), options);
    }
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "success") {assert.equal((await operation).exitCode, 0); assert.ok(chunks); inspect(await readFuseFile(fs, "/source.odt"), input, "inline");}
    else {
      if (mode === "storage") {assert.equal((await operation).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"));}
      else await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("does not resolve a missing endnote picture against body relationships", async () => {
  const parts = readZipArchiveEntries(fixture("inline"));
  parts.delete("word/_rels/endnotes.xml.rels");
  const input = createStoredZipArchive(Object.fromEntries(parts)), saved = encode("previous"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("endnote image"));
  assert.deepEqual(files.get("/source.odt"), saved);
});

it("resolves picture IDs relative to a relocated endnote part", async () => {
  const parts = readZipArchiveEntries(fixture("inline"));
  parts.set("word/notes/endnotes.xml", parts.get("word/endnotes.xml")!);
  parts.delete("word/endnotes.xml");
  parts.delete("word/_rels/endnotes.xml.rels");
  parts.set("word/notes/_rels/endnotes.xml.rels", encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdNoteImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>'));
  // Reuse the note's image ID for a different body resource. Neither its ID nor
  // its target is meaningful outside the relationship owner's part.
  parts.set("word/_rels/document.xml.rels", encode(decode(parts.get("word/_rels/document.xml.rels"))
    .replace('Target="endnotes.xml"', 'Target="notes/endnotes.xml"')
    .replace('Id="rIdBodyEffect"', 'Id="rIdNoteImage"')
    .replace('Target="media/image1.png"', 'Target="media/body.png"')));
  parts.set("word/media/body.png", encode("not the note image"));
  parts.set("[Content_Types].xml", encode(decode(parts.get("[Content_Types].xml")).replace('/word/endnotes.xml', '/word/notes/endnotes.xml')));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, "inline");
});
