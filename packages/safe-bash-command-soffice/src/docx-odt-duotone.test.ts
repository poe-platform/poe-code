import assert from "node:assert/strict";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
// Samples recorded from LibreOfficeDev 24.8.8.0.0 WASM exports (@matbee/libreoffice-converter 2.7.2).
const source = [[32,64,96], [64,96,128], [96,128,160], [128,160,192], [160,192,224], [192,64,32], [128,128,128], [0,255,0]];
const cases = [
  {colors: [], pixels: source},
  {colors: ["000000", "FFFFFF"], pixels: [58,90,122,154,186,98,128,150].map(n => [n,n,n])},
  {colors: ["FFFFFF", "000000"], pixels: [197,165,133,101,69,157,127,105].map(n => [n,n,n])},
  {colors: ["123456", "F4C36B"], pixels: [[68,84,90], [97,101,92], [125,120,95], [154,137,98], [181,156,101], [104,106,93], [130,122,95], [150,135,97]]},
  {colors: ["B03050", "B03050"], pixels: source.map(() => [175,47,79])}
];
function document(story: string, selected = cases, size = 8, extra = "") {
  const pixels = Uint8Array.from({length: size * size * 4}, (_, i) => i % 4 === 3 ? [255,128,0][Math.floor(i / (size * 4)) % 3]! : source[Math.floor(i / 4) % 8]![i % 4]!);
  const png = encodePng({width: size, height: size, data: pixels.slice()});
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pictures = selected.map(({colors}, i) => `<w:p><w:r><w:t>Before${i}</w:t></w:r><w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="609600" cy="304800"/><wp:docPr id="${i+1}" name="Picture${i}" title="Title${i}" descr="Description${i}"/><a:graphic><a:graphicData><a:blip r:embed="pic">${colors.length ? `<a:duotone>${colors.map(color => `<a:srgbClr val="${color}"/>`).join("")}</a:duotone>` : ""}${extra}</a:blip></a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:r><w:t>After${i}</w:t></w:r></w:p>`).join("");
  const entries: Record<string, Uint8Array> = {
    "word/document.xml": encode(`<w:document ${ns}><w:body>${story === "body" ? pictures : '<w:p><w:r><w:t>Body</w:t></w:r></w:p>'}<w:sectPr>${story === "body" ? "" : `<w:${story}Reference w:type="default" r:id="story"/>`}</w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="pic" Type="${rel}/image" Target="media/pic.png"/>${story === "body" ? "" : `<Relationship Id="story" Type="${rel}/${story}" Target="${story}.xml"/>`}</Relationships>`),
    "word/media/pic.png": png
  };
  if (story !== "body") {
    const tag = story === "header" ? "hdr" : "ftr";
    entries[`word/${story}.xml`] = encode(`<w:${tag} ${ns}>${pictures}</w:${tag}>`);
    entries[`word/_rels/${story}.xml.rels`] = encode(`<Relationships><Relationship Id="pic" Type="${rel}/image" Target="media/pic.png"/></Relationships>`);
  }
  return {input: createStoredZipArchive(entries), png, pixels};
}
function inspect(output: Uint8Array, story: string, original: ReturnType<typeof document>, selected = cases, size = 8, grayscale = false) {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get(story === "body" ? "content.xml" : "styles.xml"))))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, selected.length);
  for (const [i, frame] of frames.entries()) {
    assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
    assert.equal(attr(frame, "anchor-type"), "as-char"); assert.equal(attr(frame, "transform"), undefined);
    assert.equal(frame.children.find(n => n.localName === "title")?.text, `Title${i}`);
    assert.equal(frame.children.find(n => n.localName === "desc")?.text, `Description${i}`);
    const style = nodes.find(n => n.localName === "style" && attr(n, "name") === attr(frame, "style-name"))!;
    const properties = style.children.find(n => n.localName === "graphic-properties")!;
    assert.equal(attr(properties, "color-mode") ?? "standard", grayscale ? "greyscale" : "standard");
    const bytes = entries.get(attr(frame.children.find(n => n.localName === "image")!, "href")!)!;
    const image = decodePngImage(bytes);
    assert.equal(image.width, size); assert.equal(image.height, size);
    if (!selected[i]!.colors.length) assert.deepEqual(bytes, original.png);
    for (let p = 0; p < size * size; p++) {
      assert.equal(image.data[p * 4 + 3], original.pixels[p * 4 + 3]);
      if (image.data[p * 4 + 3]) assert.deepEqual([...image.data.subarray(p * 4, p * 4 + 3)], selected[i]!.pixels[p % 8]);
    }
  }
  const xml = decode(entries.get(story === "body" ? "content.xml" : "styles.xml"));
  for (let i = 0; i < selected.length; i++) {assert.ok(xml.includes(`Before${i}`)); assert.ok(xml.includes(`After${i}`));}
}
for (const story of ["body", "header", "footer"]) it(`bakes exact two-color DOCX ${story} pictures without changing alpha, layout or metadata`, async () => {
  const original = document(story), saved = original.input.slice(), fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/source.docx", original.input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "odt", "/source.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    inspect(await readFuseFile(fs, "/source.odt"), story, original);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), saved);
  } finally {await fs.destroy();}
});
it("shares the transform with buffered ODT conversion and preserves editable grayscale", async () => {
  const selected = [cases[3]!], original = document("body", selected, 8, "<a:grayscl/>"), files = new Map([["/source.docx", original.input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, "body", original, selected, 8, true);
});
it("keeps synchronous ODT conversion explicitly unsupported and leaves output unchanged", () => {
  const original = document("header"), saved = encode("previous ODT"), files = new Map([["/source.docx", original.input], ["/source.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("requires the asynchronous"));
  assert.deepEqual(files.get("/source.odt"), saved);
});
for (const mode of ["bounded", "cancel", "storage", "output limit", "publish"] as const) it(`keeps duotone IO bounded and output atomic (${mode})`, async t => {
  const original = document("body", [cases[4]!], 80), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const saved = encode("previous ODT"), failure = new Error(mode), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write, read = PagedStorage.prototype.read;
  let transformed = false, stderr = "";
  t.mock.method(PagedStorage.prototype, "read", function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (bytes.length >= 4 && bytes[0] === 175 && bytes[1] === 47 && bytes[2] === 79) {
      transformed = true;
      if (mode === "cancel") controller.abort(failure);
      if (mode === "storage") throw failure;
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", original.input); await writeFuseFile(backing, "/source.odt", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "odt", "/source.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    if (mode === "bounded" || mode === "storage") assert.equal((await pending).exitCode, mode === "bounded" ? 0 : 1, stderr);
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(transformed);
    if (mode === "bounded") inspect(await readFuseFile(backing, "/source.odt"), "body", original, [cases[4]!], 80);
    else assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original.input);
    assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});
for (const colors of [["123456"], ["12xx56", "FFFFFF"], ["1".repeat(16385), "FFFFFF"], ["000000", "FFFFFF", "123456"]]) it(`rejects invalid duotone endpoints atomically (${colors.map(c => c.length > 6 ? "oversized" : c).join(",")})`, async () => {
  const original = document("body", [{colors, pixels: source}]), saved = encode("previous ODT");
  const files = new Map([["/source.docx", original.input], ["/source.odt", saved]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("duotone"), result.stderr);
  assert.deepEqual(files.get("/source.odt"), saved);
});
