import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng, encodeJpeg} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const colors = [0x204060, 0x406080, 0x6080a0, 0x80a0c0, 0xa0c0e0, 0xc04020, 0x808080, 0x00ff00];
const pixels = Uint8Array.from({length: 80 * 40 * 4}, (_, index) => {
  const pixel = Math.floor(index / 4), x = pixel % 80, y = Math.floor(pixel / 80);
  return index % 4 === 3 ? (x >= 20 && x < 60 && y >= 20 ? 0 : 255) : colors[Math.floor(x / 10)]! >>> ((2 - index % 4) * 8) & 255;
});
const media = encodePng({width: 80, height: 40, data: pixels.slice()});
const replacement = (from = "204060", to = "B03050") => `<a:clrChange><a:clrFrom><a:srgbClr val="${from}"/></a:clrFrom><a:clrTo><a:srgbClr val="${to}"/></a:clrTo></a:clrChange>`;
function document(effects: string[], story = "body", bitmap = media, inline = false) {
  const namespaces = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const paragraphs = effects.map(effect => `<w:p>${inline ? '<w:r><w:t>Before</w:t></w:r>' : ''}<w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="609600" cy="304800"/><wp:docPr id="1" name="Color bars" title="Title" descr="Description"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image">${effect}</a:blip></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="609600" cy="304800"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`).join("");
  const relationships = '<Relationship Id="image" Target="media/image.png" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/>';
  const entries: Record<string, Uint8Array> = {
    "word/document.xml": encode(`<w:document ${namespaces}><w:body>${story === "body" ? paragraphs : '<w:p><w:r><w:t>Body</w:t></w:r></w:p>'}<w:sectPr>${story === "body" ? "" : `<w:${story}Reference w:type="default" r:id="story"/>`}</w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${relationships}<Relationship Id="story" Target="story.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}"/></Relationships>`),
    "word/media/image.png": bitmap
  };
  if (story !== "body") {
    const tag = story === "header" ? "hdr" : "ftr";
    entries["word/story.xml"] = encode(`<w:${tag} ${namespaces}>${paragraphs}</w:${tag}>`);
    entries["word/_rels/story.xml.rels"] = encode(`<Relationships>${relationships}</Relationships>`);
  }
  return createStoredZipArchive(entries);
}
const args = ["--headless", "--convert-to", "odt", "/source.docx"];
async function buffered(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return files.get("/source.odt")!;
}
function inspect(output: Uint8Array, alphas: readonly (number | undefined)[]) {
  const entries = readZipArchiveEntries(output);
  const roots = ["content.xml", "styles.xml"].map(name => parseXml(decode(entries.get(name))));
  const frames = roots.flatMap(root => [...elements(root)]).filter(node => node.localName === "frame");
  assert.equal(frames.length, alphas.length);
  for (const [index, frame] of frames.entries()) {
    assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
    const image = frame.children.find(node => node.localName === "image")!;
    const bytes = entries.get(attr(image, "href")!)!, expected = pixels.slice();
    if (alphas[index] !== undefined) for (let y = 0; y < 40; y++) for (let x = 0; x < 10; x++)
      expected.set([176, 48, 80, alphas[index]!], (y * 80 + x) * 4);
    const bitmap = decodePngImage(bytes);
    assert.equal(bitmap.width, 80); assert.equal(bitmap.height, 40);
    assert.equal(Buffer.compare(bitmap.data, expected), 0, `picture ${index} RGBA pixels match the recorded replacement`);
    if (alphas[index] === undefined) assert.deepEqual(bytes, media, "no-op keeps original PNG bytes");
  }
  return JSON.stringify(roots, (key, value: unknown) => key === "attributes" && Array.isArray(value)
    ? value.map(attribute => attribute.localName === "href" ? {...attribute, value: "picture"} : attribute) : value);
}

// Recorded with @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0:
// PNG tolerance is 1 per channel. Exact 204060 -> B03050 has alpha 254;
// near1 214161 -> B03050 has alpha 255. All 800 transparent-hole pixels survive.
for (const story of ["body", "header", "footer"]) it(`bakes only matching explicit PNG replacements in ODT ${story}`, async () => {
  const effects = ["", replacement(), replacement("214161"), replacement("224262"), replacement("294969"), replacement("2A4A6A"), replacement("FA01AB"), replacement("204060", "204060")];
  const output = await buffered(document(effects, story));
  const control = await buffered(document(effects.map(() => ""), story));
  assert.deepEqual(inspect(output, [undefined, 254, 255, undefined, undefined, undefined, undefined, undefined]), inspect(control, effects.map(() => undefined)), "text, frame geometry, metadata and styles stay intact");
});
it("keeps replacements local to each use of shared media beside text", async () => {
  inspect(await buffered(document([replacement(), "", replacement("214161")], "body", media, true)), [254, undefined, 255]);
});
it("does not broaden replacement to theme colors, alpha destinations, mixed effects or JPEG", async () => {
  const effects = [replacement().replace('<a:srgbClr val="204060"/>', '<a:schemeClr val="accent1"/>'),
    replacement().replace('<a:srgbClr val="B03050"/>', '<a:srgbClr val="B03050"><a:alpha val="0"/></a:srgbClr>'),
    replacement() + '<a:grayscl/>', replacement() + replacement("214161")];
  for (const effect of effects) {
    const entries = readZipArchiveEntries(await buffered(document([effect])));
    assert.deepEqual([...entries].find(([path]) => path.startsWith("Pictures/"))![1], media);
  }
  const jpeg = encodeJpeg({width: 80, height: 40, data: pixels.slice()});
  const entries = readZipArchiveEntries(await buffered(document([replacement()], "body", jpeg)));
  assert.deepEqual([...entries].find(([path]) => path.startsWith("Pictures/"))![1], jpeg);
});

for (const mode of ["command", "file", "output limit", "cancel", "storage"] as const) it(`keeps color replacement bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document([replacement()]), previous = encode("previous ODT"), failure = new Error(mode);
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (bytes[0] === 176 && bytes[1] === 48 && bytes[2] === 80 && bytes[3] === 254) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async read(...params: Parameters<typeof backing.read>) {assert.ok(params[3] <= 16384); return backing.read(...params);},
    async write(...params: Parameters<NonNullable<typeof backing.write>>) {assert.ok(params[3].length <= 16384); return backing.write!(...params);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", previous);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(args), stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 8} : {}, ...io});
    if (mode === "command" || mode === "file") {assert.equal((await pending).exitCode, 0, diagnostic); inspect(await readFuseFile(backing, "/source.odt"), [254]);}
    else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("storage"));}
      else await assert.rejects(async () => pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), previous);
    }
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
it("keeps synchronous ODT conversion unsupported and atomic", () => {
  const input = document([replacement()]), previous = encode("previous ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("ODT conversion requires the asynchronous"));
  assert.deepEqual(files.get("/source.odt"), previous); assert.deepEqual(files.get("/source.docx"), input);
});

for (const color of ["", "xyz123", "12345", "F".repeat(65)]) it(`rejects malformed replacement colors atomically (${color})`, async () => {
  const input = document([replacement(color)]), previous = encode("previous ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Invalid DOCX picture replacement color"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), previous); assert.deepEqual(files.get("/source.docx"), input);
});
