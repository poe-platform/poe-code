import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const media = encodePng({width: 4, height: 2, data: new Uint8Array([
  255, 0, 0, 0, 0, 255, 0, 32, 0, 0, 255, 64, 255, 255, 0, 96,
  255, 0, 255, 128, 0, 255, 255, 160, 128, 128, 128, 192, 255, 255, 255, 255
])});
const namespaces = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
function document(pictures: readonly {rotation: number; effect: string}[], story = "body", inlineText = "") {
  const paragraphs = pictures.map(({rotation, effect}) => `<w:p>${inlineText ? `<w:r><w:t>${inlineText}</w:t></w:r>` : ""}<w:r><w:drawing><wp:inline distL="0" distR="0">` +
    '<wp:extent cx="609600" cy="304800"/><a:graphic><a:graphicData><pic:pic><pic:blipFill>' +
    `<a:blip r:embed="image">${effect}</a:blip></pic:blipFill><pic:spPr><a:xfrm rot="${rotation * 60000}">` +
    '<a:off x="0" y="0"/><a:ext cx="609600" cy="304800"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>').join("");
  const text = '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' + paragraphs + '<w:p><w:r><w:t>After</w:t></w:r></w:p>';
  const relationships = '<Relationship Id="image" Target="media/image.png" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/>';
  const entries: Record<string, Uint8Array> = {
    "word/document.xml": encode(`<w:document ${namespaces}><w:body>${story === "body" ? text : '<w:p><w:r><w:t>Body</w:t></w:r></w:p>'}<w:sectPr>` +
      (story === "body" ? "" : `<w:${story}Reference w:type="default" r:id="story"/><w:pgMar w:top="5000" w:bottom="5000" w:header="720" w:footer="720"/>`) + '</w:sectPr></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode(`<Relationships>${relationships}<Relationship Id="story" Target="story.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}"/></Relationships>`),
    "word/media/image.png": media
  };
  if (story !== "body") {
    const tag = story === "header" ? "hdr" : "ftr";
    entries["word/story.xml"] = encode(`<w:${tag} ${namespaces}>${text}</w:${tag}>`);
    entries["word/_rels/story.xml.rels"] = encode(`<Relationships>${relationships}</Relationships>`);
  }
  return createStoredZipArchive(entries);
}
function inspect(output: Uint8Array, expected: readonly number[]) {
  const entries = readZipArchiveEntries(output);
  const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(entries.get(name))))]);
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, expected.length);
  for (const [index, frame] of frames.entries()) {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    const properties = style.children.find(node => node.localName === "graphic-properties")!;
    assert.equal(attr(properties, "image-opacity") ?? "100%", `${expected[index]}%`);
    assert.equal(attr(properties, "opacity"), undefined, "use image opacity, not shape opacity");
    const image = frame.children.find(node => node.localName === "image")!;
    assert.deepEqual(entries.get(attr(image, "href")!), media, "retain exact PNG bytes, including transparent pixels");
  }
  return ["content.xml", "styles.xml"].map(name => decode(entries.get(name)).replaceAll(' draw:image-opacity="0%"', "").replaceAll(' draw:image-opacity="33%"', "").replaceAll(' draw:image-opacity="50%"', "").replaceAll(' draw:image-opacity="100%"', ""));
}
const args = ["--headless", "--convert-to", "odt", "/source.docx"];
async function buffered(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return files.get("/source.odt")!;
}

// LibreOfficeDev 24.8.8.0.0 / @matbee/libreoffice-converter 2.7.2:
// rotated alphaModFix 0/33333/50000/100000 -> 0/33/50/100%; plain Writer
// pictures in body/header/footer ignore it. Geometry and PNG bytes stay intact.
for (const story of ["body", "header", "footer"]) it(`retains only rotated body picture opacity (${story})`, async () => {
  for (const rotation of story === "body" ? [0, 30] : [0]) {
    const pictures = [undefined, 0, 33333, 50000, 100000].map(amount => ({rotation,
      effect: amount === undefined ? "" : `<a:alphaModFix amt="${amount}"/>`}));
    const output = await buffered(document(pictures, story));
    const control = await buffered(document(pictures.map(picture => ({...picture, effect: ""})), story));
    assert.deepEqual(inspect(output, rotation ? [100, 0, 33, 50, 100] : pictures.map(() => 100)),
      inspect(control, pictures.map(() => 100)), "all text, styles and frame geometry are unchanged");
  }
});

it("keeps ignored alpha effects inert on plain and rotated pictures", async () => {
  const effects = ["alphaRepl", "alphaBiLevel"].flatMap(name => [0, 50000, 100000].map(amount => `<a:${name} ${name === "alphaRepl" ? "a" : "thresh"}="${amount}"/>`))
    .concat(["alphaInv", "alphaCeiling", "alphaFloor"].map(name => `<a:${name}/>`));
  for (const rotation of [0, 30]) {
    const pictures = effects.map(effect => ({rotation, effect}));
    assert.deepEqual(inspect(await buffered(document(pictures)), pictures.map(() => 100)),
      inspect(await buffered(document(pictures.map(picture => ({...picture, effect: ""})))), pictures.map(() => 100)));
  }
});

it("retains opacity beside text and other editable picture effects", async () => {
  const effects = '<a:grayscl/><a:lum bright="10000"/>';
  const output = await buffered(document([{rotation: 30, effect: `${effects}<a:alphaModFix amt=" +&#53;0999 "/>`}], "body", "Inline"));
  const control = await buffered(document([{rotation: 30, effect: effects}], "body", "Inline"));
  assert.deepEqual(inspect(output, [50]), inspect(control, [100]));
  const content = decode(readZipArchiveEntries(output).get("content.xml"));
  assert.ok(content.includes('draw:luminance="10%"'));
  assert.ok(content.includes('draw:color-mode="greyscale"'));
  assert.ok(content.includes("Inline"));
});

for (const mode of ["command", "file", "output limit", "cancel", "storage"] as const) it(`preserves opacity through bounded retained IO (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document([{rotation: 30, effect: '<a:alphaModFix amt="50000"/>'}]), previous = encode("previous ODT");
  const failure = new Error(mode), write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('draw:image-opacity="50%"')) {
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
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      signal: controller.signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 8} : {}, ...io});
    if (mode === "command" || mode === "file") {assert.equal((await pending).exitCode, 0, diagnostic); inspect(await readFuseFile(backing, "/source.odt"), [50]);}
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

it("keeps synchronous ODT conversion explicitly unsupported and atomic", () => {
  const input = document([{rotation: 30, effect: '<a:alphaModFix amt="50000"/>'}]), previous = encode("previous ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ODT conversion requires the asynchronous"));
  assert.deepEqual(files.get("/source.odt"), previous);
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const amount of ["", "NaN", "0x10", "1.5", "-1", "100001", "9".repeat(65)]) it(`rejects invalid rotated picture opacity atomically (${amount})`, async () => {
  const input = document([{rotation: 30, effect: `<a:alphaModFix amt="${amount}"/>`}]), previous = encode("previous ODT");
  const files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX picture opacity"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), previous);
  assert.deepEqual(files.get("/source.docx"), input);
});
