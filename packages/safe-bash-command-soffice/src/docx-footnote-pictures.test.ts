import assert from "node:assert/strict";
import {it} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-footnote-pictures/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const encode = (value: string) => new TextEncoder().encode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function flow(node: XmlElement): string {
  if (node.localName === "frame") return "[IMAGE]";
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? flow(part) : part.kind === "text" ? part.text : "").join("");
}
type Case = keyof typeof reference;
const fixture = (name: Case) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-footnote-pictures/${name}.docx`, import.meta.url)));
// Recorded with LibreOfficeDev 24.8.8.0.0 Emscripten, @matbee/libreoffice-converter 2.7.2.
// Fixtures omit unused package parts and styles; note XML and PNG bytes are unchanged.
// Compare note structure and original media; direct-PDF versus ODT layout differs in the oracle.
function inspect(output: Uint8Array, input: Uint8Array, name: Case) {
  const expected = reference[name], entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const notes = nodes.filter(node => node.localName === "note");
  assert.equal(notes.length, expected.citation === null ? 0 : 1);
  const body = expected.citation === null ? nodes.find(node => node.localName === "text")! : notes[0]!.children.find(node => node.localName === "note-body")!;
  if (expected.citation !== null) {
    assert.equal(attr(notes[0]!, "note-class"), "footnote");
    assert.equal(flow(notes[0]!.children.find(node => node.localName === "note-citation")!), expected.citation);
    const main = nodes.find(node => node.localName === "text")!;
    assert.equal(flow(main), `Body before 1${expected.paragraphs.join("")} Body after`);
  }
  assert.deepEqual(body.children.filter(node => node.localName === "p").map(flow), expected.paragraphs);
  const frames = [...elements(body)].filter(node => node.localName === "frame");
  assert.equal(frames.length, expected.frames.length);
  assert.equal(nodes.filter(node => node.localName === "frame").length, frames.length);
  const manifest = [...elements(parseXml(decode(entries.get("META-INF/manifest.xml"))))];
  for (const [index, frame] of frames.entries()) {
    assert.equal(attr(frame, "anchor-type"), "as-char");
    // Writer serializes rounded inches; keep the authored 48 x 24pt dimensions.
    for (const dimension of ["width", "height"] as const) {
      const points = Number.parseFloat(attr(frame, dimension)!);
      assert.ok(Math.abs(points - Number.parseFloat(expected.frames[index]![dimension]) * 72) < 0.02);
      assert.equal(attr(frame, dimension), dimension === "width" ? "48pt" : "24pt");
    }
    const path = attr(frame.children.find(node => node.localName === "image")!, "href")!;
    assert.deepEqual(entries.get(path), readZipArchiveEntries(input).get("word/media/image1.png"));
    assert.equal(createHash("sha256").update(entries.get(path)!).digest("hex"), expected.frames[index]!.sha256);
    assert.ok(manifest.some(node => attr(node, "full-path") === path && attr(node, "media-type") === "image/png"));
  }
}
for (const name of Object.keys(reference) as Case[]) it(`retains DOCX ${name} in editable ODT`, async () => {
  const input = fixture(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, name);
  assert.deepEqual(input, original);
});

it("resolves pictures relative to the footnote part, independently of document relationship IDs", async () => {
  const input = fixture("footnote-inline"), entries = readZipArchiveEntries(input);
  entries.set("word/_rels/document.xml.rels", encode(decode(entries.get("word/_rels/document.xml.rels"))
    .replace('Target="footnotes.xml"', 'Target="notes/footnotes.xml"').replace('</ns0:Relationships>', '<ns0:Relationship Id="rIdNoteImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="missing.png"/></ns0:Relationships>')));
  entries.set("[Content_Types].xml", encode(decode(entries.get("[Content_Types].xml")).replace('PartName="/word/footnotes.xml"', 'PartName="/word/notes/footnotes.xml"')));
  entries.set("word/notes/footnotes.xml", entries.get("word/footnotes.xml")!);
  entries.set("word/notes/_rels/footnotes.xml.rels", encode(decode(entries.get("word/_rels/footnotes.xml.rels")).replace('Target="media/image1.png"', 'Target="../media/image1.png"')));
  entries.delete("word/footnotes.xml"); entries.delete("word/_rels/footnotes.xml.rels");
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, "footnote-inline");
});

for (const mode of ["command", "file", "input limit", "output limit", "cancel", "storage", "publish"] as const)
it(`keeps footnote picture IO bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footnote-image-only"), previous = encode("previous ODT"), scratch = new Set<unknown>();
  let diagnostic = "", opened = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('<draw:frame')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", previous);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "command" || mode === "file") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, "footnote-image-only");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), previous);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const [name, rels, message] of [
  ["missing", "", "Missing referenced DOCX footnote image"],
  ["external", '<Relationship Id="rIdNoteImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/pic.png" TargetMode="External"/>', "Invalid DOCX image relationship"],
  ["duplicate", '<Relationship Id="rIdNoteImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>'.repeat(2), "Invalid duplicate DOCX footnote image relationship"]
]) it(`rejects ${name} footnote image relationships without publishing`, async () => {
  const entries = readZipArchiveEntries(fixture("footnote-inline"));
  entries.set("word/_rels/footnotes.xml.rels", encode(`<Relationships>${rels}</Relationships>`));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice(), previous = encode("saved output");
  const files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(message!), result.stderr);
  assert.deepEqual(files.get("/source.odt"), previous);
  assert.deepEqual(input, original);
});
