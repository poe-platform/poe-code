import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {encodePng, encodeJpeg} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {retainTextOdt} from "./retained-odt-writer.js";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
async function source(count: number) {
  const fixture = new Uint8Array(await readFile(new URL("./fixtures/docx-odt-image-margins/zero.docx", import.meta.url)));
  const image = [...readZipArchiveEntries(fixture)].find(([path]) => path.startsWith("word/media/"))![1];
  const drawings = Array.from({length: count}, (_, index) => `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${914400 + index * 12700}" cy="457200"/><wp:docPr id="${index + 1}" name="Picture${index + 1}" title="Title${index + 1}" descr="Description${index + 1}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="pic"/><a:srcRect l="${index * 1000}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`).join("");
  return {image, input: createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${drawings}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="pic" Target="media/pic.png" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/></Relationships>'),
    "word/media/pic.png": image
  })};
}

for (const count of [1, 8, 32]) it(`shares one ODT payload across ${count} DOCX picture frames`, async () => {
  const {input, image} = await source(count), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const entries = readZipArchiveEntries(files.get("/source.odt")!);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame"), images = nodes.filter(node => node.localName === "image");
  assert.equal(frames.length, count);
  assert.equal(images.length, count);
  assert.equal(new Set(frames.map(frame => attr(frame, "name"))).size, count);
  // Recorded LibreOffice 2.7.2 counts: each placement count keeps one 144-byte PNG.
  assert.equal(new Set(images.map(node => attr(node, "href"))).size, 1);
  const pictures = [...entries].filter(([path]) => path.startsWith("Pictures/"));
  assert.equal(pictures.length, 1);
  assert.equal(pictures[0]![1].length, 144);
  assert.deepEqual(pictures[0]![1], image);
  assert.equal(attr(images[0]!, "href"), pictures[0]![0]);
  const manifest = [...elements(parseXml(decode(entries.get("META-INF/manifest.xml"))))];
  assert.equal(manifest.filter(node => attr(node, "full-path")?.startsWith("Pictures/")).length, 1);
  const clips = new Set<string | undefined>();
  for (const [index, frame] of frames.entries()) {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    clips.add(attr(style.children.find(node => node.localName === "graphic-properties")!, "clip"));
    assert.equal(attr(frame, "width"), `${72 + index}pt`);
    assert.equal(attr(frame, "height"), "36pt");
    assert.equal(frame.children.find(node => node.localName === "title")?.content.map(part => part.kind === "text" ? part.text : "").join(""), `Title${index + 1}`);
    assert.equal(frame.children.find(node => node.localName === "desc")?.content.map(part => part.kind === "text" ? part.text : "").join(""), `Description${index + 1}`);
  }
  assert.equal(clips.size, count, "each frame keeps its independent crop");
});

it("streams distinct and independently transformed retained payloads once each", async t => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const bitmap = {width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255)};
    const original = encodePng({...bitmap, data: bitmap.data.slice()}), reflected = encodePng({...bitmap, data: Uint8Array.of(0, 255, 0, 255, 255, 0, 0, 255)});
    // Separate resolved sources stay separate, even when their bytes match.
    const payloads = [original, reflected, encodeJpeg(bitmap), original.slice()];
    const spans: {position: number; size: number}[] = [];
    for (const bytes of payloads) spans.push({position: await storage.append(bytes), size: bytes.length});
    const document = new RetainedOfficeBlocks(storage, signal), placements = [0, 1, 0, 2, 3, 1];
    for (const [index, source] of placements.entries()) await document.addImage(spans[source]!, 72, 36, 0, false, false, undefined, {x: index * 10, y: index * 5});
    const reads = payloads.map(() => 0), signatures = payloads.map(() => 0), read = storage.read;
    t.mock.method(storage, "read", async (position: number, length: number) => {
      assert.ok(length <= 16384);
      for (const [index, span] of spans.entries()) if (position === span.position) {
        if (length === span.size) reads[index]!++;
        if (length === 8) signatures[index]!++;
      }
      return read.call(storage, position, length);
    });
    const archive = await retainTextOdt(storage, document, signal), chunks = [];
    for await (const chunk of archive.read()) chunks.push(chunk);
    const entries = readZipArchiveEntries(Buffer.concat(chunks));
    assert.deepEqual(reads, [1, 1, 1, 1], "read each full payload once, regardless of placement count");
    assert.deepEqual(signatures, [1, 1, 1, 1]);
    const pictures = [...entries].filter(([path]) => path.startsWith("Pictures/"));
    assert.equal(pictures.length, 4);
    for (const [index, [, bytes]] of pictures.entries()) assert.deepEqual(bytes, payloads[index]);
    const nodes = [...elements(parseXml(decode(entries.get("content.xml"))))];
    const frames = nodes.filter(node => node.localName === "frame"), images = nodes.filter(node => node.localName === "image");
    assert.deepEqual(images.map(image => attr(image, "href")), placements.map(index => pictures[index]![0]));
    assert.deepEqual(frames.map(frame => [attr(frame, "x"), attr(frame, "y")]), placements.map((_, index) => [`${index * 10}pt`, `${index * 5}pt`]));
    const manifest = [...elements(parseXml(decode(entries.get("META-INF/manifest.xml"))))].filter(node => attr(node, "full-path")?.startsWith("Pictures/"));
    assert.deepEqual(manifest.map(node => [attr(node, "full-path"), attr(node, "media-type")]), pictures.map(([path], index) => [path, index === 2 ? "image/jpeg" : "image/png"]));
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["output limit", "cancel"] as const) it(`preserves existing ODT output and releases storage on ${mode} with shared pictures`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel shared image conversion");
  const {input} = await source(8), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let cancelled = false, framesWritten = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('<draw:image xlink:href="')) framesWritten++;
    if (mode === "cancel" && framesWritten === 2) {cancelled = true; controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  const filesystem = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {
      filesystem, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.equal(cancelled, mode === "cancel");
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});
