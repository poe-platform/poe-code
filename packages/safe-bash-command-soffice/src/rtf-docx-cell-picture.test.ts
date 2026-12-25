import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import sample from "./fixtures/rtf-docx-cell-picture.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const hash = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const content = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "t" || node.localName === "drawing").map(node => node.localName === "drawing" ? "image" : node.text).filter(Boolean);
function inspect(output: Uint8Array, paragraphs = sample.paragraphs) {
  const parts = readZipArchiveEntries(output), document = parseXml(decode(parts.get("word/document.xml")));
  const body = document.children.find(node => node.localName === "body")!;
  assert.deepEqual(body.children.filter(node => node.localName !== "sectPr").map(node => node.localName), ["tbl", "p"]);
  assert.deepEqual(body.children.filter(node => node.localName === "p").map(node => content(node).join("")), paragraphs);
  const cells = [...elements(body)].filter(node => node.localName === "tc");
  assert.equal(cells.length, 2);
  for (const cell of cells) assert.equal(cell.children.filter(node => node.localName === "p").length, 1);
  const drawings = [...elements(body)].filter(node => node.localName === "drawing");
  const relations = parts.has("word/_rels/document.xml.rels") ? parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children : [];
  for (const drawing of drawings) {
    const nodes = [...elements(drawing)];
    assert.equal(drawing.children[0]!.localName, "inline");
    assert.deepEqual(["cx", "cy"].map(name => Number(attr(nodes.find(node => node.localName === "extent")!, name))), sample.extent);
    const id = attr(nodes.find(node => node.localName === "blip")!, "embed");
    const relation = relations.find(node => attr(node, "Id") === id)!;
    assert.equal(attr(relation, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image");
    const media = parts.get(`word/${attr(relation, "Target")}`)!;
    assert.equal(hash(media), sample.mediaSHA256);
    const png = decodePngImage(media);
    assert.deepEqual([png.width, png.height], [64, 40]);
    const rgb = Uint8Array.from(png.data.filter((_, index) => index % 4 !== 3));
    assert.equal(hash(rgb), sample.rgbSHA256);
  }
  assert.equal([...parts.keys()].filter(name => name.startsWith("word/media/")).length, drawings.length);
  assert.equal(new Set([...elements(body)].filter(node => node.localName === "docPr").map(node => attr(node, "id"))).size, drawings.length);
  return cells.map(content);
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual(files.get("/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Recorded WASM DOCX ownership and image decode; provenance is in the fixture.
// The reference has a small paint-bound difference: this asserts editable content,
// exact PNG pixels and authored extents, not full raster parity.
for (const route of ["sync", "command", "async", "file"] as const)
it(`preserves the recorded PNG and surrounding text in its DOCX cell (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(hash(input), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(input, route)), sample.cells);
});

const pictureStart = sample.rtf.indexOf("{\\pict");
const picture = sample.rtf.slice(pictureStart, sample.rtf.indexOf("}", pictureStart) + 1);
for (const route of ["sync", "command"] as const) {
  for (const [name, source, cells] of [
    ["picture removed", sample.rtf.replace(picture, ""), [["Before\u2006 \u2006 After."], ["RIGHT."]]],
    ["picture only", sample.rtf.replace("Before ", "").replace(" After.", ""), [["image"], ["RIGHT."]]],
    ["adjacent pictures", sample.rtf.replace(picture, picture + picture), [["Before ", "image", "image", " After."], ["RIGHT."]]],
    ["second cell picture", sample.rtf.replace("RIGHT.", "RIGHT." + picture), [sample.cells[0], ["RIGHT.", "image"]]],
    ["split placeholder", sample.rtf.replace("Before ", "a".repeat(4094)), [["a".repeat(4094), "image", " After."], ["RIGHT."]]],
    ["Unicode before picture", sample.rtf.replace("Before ", "a".repeat(4095) + "\\u233? "), [["a".repeat(4095) + "é ", "image", " After."], ["RIGHT."]]]
  ] as const) it(`preserves cell ownership for ${name} (${route})`, async () => {
    assert.deepEqual(inspect(await convert(encode(source), route)), cells);
  });
}

for (const route of ["sync", "command"] as const) it(`shares image relationships between cells and body paragraphs (${route})`, async () => {
  const source = sample.rtf.replace("RESET.", "RESET." + picture + "END.");
  assert.deepEqual(inspect(await convert(encode(source), route), ["RESET.imageEND."]), sample.cells);
});

for (const mode of ["success", "output limit", "cancel picture", "publish"] as const)
it(`bounds cell picture IO and cleans scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(sample.rtf), saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write, read = PagedStorage.prototype.read;
  let serialized = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "publish") throw failure; return fs.publish!(...args);}
  };
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:drawing>")) {serialized = true; if (mode === "cancel picture") controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    const conversion = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, ...sinks,
      limits: mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {assert.equal((await conversion).exitCode, 0); assert.deepEqual(inspect(await readFuseFile(fs, "/input.docx")), sample.cells);}
    else {await assert.rejects(conversion, error => mode === "output limit" ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);}
    assert.ok(serialized); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
