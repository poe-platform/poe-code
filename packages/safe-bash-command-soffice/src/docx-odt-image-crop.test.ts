import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {encodePngImage, encodeJpegImage} from "@poe-code/image-ast";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const source = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-image-transform-${name}.docx`, import.meta.url)));
// Clip lengths in points, recorded from @matbee/libreoffice-converter 2.7.2.
// The 80x40 bitmap has a 60x30pt natural size; its authored frame is 72x36pt.
const cases = [
  ["plain", undefined],
  ["crop-left", [0, 0, 0, 14.9976]],
  ["crop-right", [0, 14.9976, 0, 0]],
  ["crop-top", [7.5024, 0, 0, 0]],
  ["crop-bottom", [0, 0, 7.5024, 0]],
  ["crop-mixed", [3.0024, 14.9976, 0, 6.012]]
] as const;
function inspect(output: Uint8Array, input: Uint8Array, expected: readonly number[] | undefined) {
  const entries = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const frames = nodes.filter(node => node.localName === "frame");
  assert.equal(frames.length, 1);
  const frame = frames[0]!;
  assert.equal(attr(frame, "width"), "72pt"); assert.equal(attr(frame, "height"), "36pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"));
  assert.equal(attr(style!, "parent-style-name"), "Graphics");
  const named = [...elements(parseXml(decode(entries.get("styles.xml"))))].find(node => node.localName === "style" && attr(node, "name") === "Graphics")!;
  assert.equal(attr(named, "family"), "graphic");
  assert.equal(named.children.length, 0);
  const clip = style?.children.find(node => node.localName === "graphic-properties");
  if (expected) {
    assert.ok(clip, "cropped frame must reference a graphic style");
    assert.equal(attr(style!, "family"), "graphic");
    const value = attr(clip, "clip")!;
    assert.ok(value.startsWith("rect(") && value.endsWith(")"));
    const lengths = value.slice(5, -1).split(",").map(part => {assert.ok(part.trim().endsWith("pt")); return Number(part.trim().slice(0, -2));});
    assert.equal(lengths.length, 4);
    lengths.forEach((length, index) => assert.ok(Math.abs(length - expected[index]!) < 0.02, `${length} != ${expected[index]}`));
  } else assert.equal(clip && attr(clip, "clip"), undefined);
  const image = frame.children.find(node => node.localName === "image")!;
  const original = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual(entries.get(attr(image, "href")!), original);
  const text = nodes.flatMap(node => node.content.filter(part => part.kind === "text").map(part => part.text)).join("");
  assert.ok(text.includes("Before") && text.includes("After"));
}
for (const [name, expected] of cases) it(`preserves editable ${name} image geometry in ODT`, async () => {
  const input = await source(name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, expected);
  assert.deepEqual(input, original);
});
for (const format of ["png", "jpeg"] as const) for (const density of [96, 144, 192, 300]) for (const left of [25000, -10000, 0])
it(`uses natural ${format} dimensions at ${density} dpi for crop ${left}`, async () => {
  const bitmap = {format: "raw", width: 160, height: 80, space: "srgb", channels: 4, depth: "uchar", density, hasAlpha: false, data: new Uint8Array(160 * 80 * 4).fill(255)} as const;
  const media = format === "png" ? encodePngImage(bitmap, {density}) : encodeJpegImage(bitmap, {density});
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/><a:srcRect l="${left}" t="0" r="0" b="0"/></pic:blipFill><pic:spPr><a:xfrm rot="0"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="image" Target="media/image.${format}"/></Relationships>`),
    [`word/media/image.${format}`]: media
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, left ? [0, 0, 0, 160 * 72 / density * left / 100000] : undefined);
});
for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps cropped ODT IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = await source("crop-mixed"), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:clip="rect(')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, cases[5][1]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
