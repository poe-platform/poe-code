import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-picture-controls/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-picture-controls/${name}.odt`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  const relationships = parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children;
  const imagePath = (image: XmlElement) => `word/${attr(relationships.find(node => attr(node, "Id") === attr(image, "r:embed"))!, "Target")}`;
  const controls = nodes.filter(node => node.name === "w:sdt");
  return {parts, nodes, controls, imagePath, images: nodes.filter(node => node.name === "a:blip"), values: controls.map(node => {
    const properties = node.children.find(child => child.name === "w:sdtPr")!;
    const [alias, tag, id] = ["alias", "tag", "id"].map(key => attr(properties.children.find(child => child.name === `w:${key}`)!, "w:val"));
    return {alias, tag, id,
      picture: properties.children.some(child => child.name === "w:picture"), images: [...elements(node)].filter(child => child.name === "a:blip").length};
  })};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes", format = "docx") {
  const args = ["--headless", "--convert-to", format, "/input.odt"], original = input.slice();
  const files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const path = `/input.${format.split(":")[0]}`;
    return route === "bytes" ? files.get(path)! : await readFuseFile(fs, path);
  } finally {await fs.destroy();}
}
function check(output: Uint8Array, sample: typeof reference.cases[number]) {
  const {parts, nodes, controls, values, images, imagePath} = inspect(output);
  assert.deepEqual(values, sample.controls);
  assert.equal(images.length, sample.images.length);
  assert.equal([...parts.keys()].filter(path => path.startsWith("word/media/")).length, images.length);
  assert.equal(nodes.filter(node => node.name === "w:t").map(node => node.text).join(""),
    `Before ${images.length === 2 ? " between " : ""} AfterUnchanged ordinary text.`);
  for (const [index, image] of images.entries()) {
    const bytes = parts.get(imagePath(image))!, expected = sample.images[index]!;
    assert.equal(hash(bytes), expected.fileSHA256);
    const bitmap = decodePngImage(bytes), rgb = new Uint8Array(bitmap.width * bitmap.height * 3);
    for (let pixel = 0; pixel < bitmap.width * bitmap.height; pixel++) rgb.set(bitmap.data.subarray(pixel * 4, pixel * 4 + 3), pixel * 3);
    assert.deepEqual([bitmap.width, bitmap.height], expected.size);
    assert.equal(hash(rgb), expected.rgbSHA256);
    if (controls.length) assert.equal([...elements(controls[index]!)].find(node => node.name === "a:blip"), image);
  }
  const extents = nodes.filter(node => node.name === "wp:extent");
  assert.equal(extents.length, images.length);
  for (const extent of extents) {
    assert.equal(Number(attr(extent, "cx")) / 12700, 72);
    assert.ok(Math.abs(Number(attr(extent, "cy")) / 12700 - 48) < 0.02);
  }
}

// Recorded Writer control metadata and decoded image hashes; no live oracle.
for (const sample of reference.cases) it(`retains recorded ODT picture controls and bindings (${sample.name})`, async () => {
  const input = fixture(sample.name);
  assert.equal(hash(input), sample.sha256);
  check(await convert(input, "command"), sample);
});
for (const route of ["file", "bytes"] as const) it(`retains independent picture bindings through ${route}`, async () => {
  check(await convert(fixture("picture-pair"), route), reference.cases.find(sample => sample.name === "picture-pair")!);
});

it("keeps empty, adjacent and ordinary pictures separate with escaped metadata and duplicate IDs", async t => {
  const parts = readZipArchiveEntries(fixture("picture-one")), xml = decode(parts.get("content.xml"));
  const start = xml.indexOf("<loext:content-control"), end = xml.indexOf("</loext:content-control>") + "</loext:content-control>".length;
  const control = xml.slice(start, end), frame = control.slice(control.indexOf("<draw:frame"), control.indexOf("</draw:frame>") + "</draw:frame>".length);
  const empty = control.replace(frame, ""), selfClosing = control.slice(0, control.indexOf(">")) + "/>";
  const label = "é".repeat(9000) + " &amp; &quot;月&quot;";
  const body = empty + selfClosing + control.replace('loext:picture="true"', 'loext:picture="1"').replace("Recipient picture 1", label)
    + control + frame + control.replace('loext:picture="true"', 'loext:picture="false"');
  parts.set("content.xml", encode(xml.slice(0, start) + body + xml.slice(end)));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const output = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts)), "bytes"));
  assert.deepEqual(output.values.map(value => [value.id, value.picture, value.images]),
    [["12345", true, 0], ["12345", true, 0], ["12345", true, 1], ["12345", true, 1], ["12345", false, 1]]);
  assert.equal(output.values[2]!.alias, "é".repeat(9000) + ' & "月"');
  assert.equal(output.images.length, 4);
  for (const image of output.images) assert.equal(hash(output.parts.get(output.imagePath(image))!), reference.cases[0]!.images[0]!.fileSHA256);
});

it("retains an independent image replacement through DOCX rereading", async () => {
  const output = await convert(fixture("picture-pair"), "bytes"), before = inspect(output);
  const path = before.imagePath(before.images[0]!), parts = new Map(before.parts), pixels = new Uint8Array(48 * 32 * 4);
  for (let i = 0; i < pixels.length; i += 4) {pixels[i + 2] = 255; pixels[i + 3] = 255;}
  const replacement = encodePng({width: 48, height: 32, data: pixels});
  parts.set(path, replacement);
  const edited = createStoredZipArchive(Object.fromEntries(parts)), after = inspect(edited);
  assert.deepEqual(after.controls, before.controls);
  for (const [name, bytes] of before.parts) if (name !== path) assert.deepEqual(after.parts.get(name), bytes);
  const files = new Map([["/edited.docx", edited]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/edited.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const odt = readZipArchiveEntries(files.get("/edited.odt")!);
  const controls = [...elements(parseXml(decode(odt.get("content.xml"))))].filter(node => node.name === "loext:content-control");
  assert.deepEqual(controls.map(node => [attr(node, "loext:picture"), attr(node, "loext:id"), attr(node, "loext:alias"), attr(node, "loext:tag")]),
    [["true", "12345", "Recipient picture 1", "picture-tag"], ["true", "12346", "Recipient picture 2", "picture-tag"]]);
  for (const [index, control] of controls.entries()) {
    const image = [...elements(control)].find(node => node.name === "draw:image")!;
    assert.deepEqual(odt.get(attr(image, "xlink:href")!), index === 0 ? replacement : before.parts.get(before.imagePath(before.images[1]!)));
  }
});

for (const count of ["one", "pair"]) it(`keeps ${count} picture controls visually plain in PDF and RTF`, async () => {
  const format = `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: "true"}, UseLosslessCompression: {type: "boolean", value: "true"}, ReduceImageResolution: {type: "boolean", value: "false"}})}`;
  const wrapped = PdfDocument.load(await convert(fixture(`picture-${count}`), "bytes", format));
  const plain = PdfDocument.load(await convert(fixture(`plain-${count}`), "bytes", format));
  assert.deepEqual(wrapped.getFormFields(), []);
  assert.deepEqual(wrapped.getPage(0).evaluateDisplayList(), plain.getPage(0).evaluateDisplayList());
  assert.deepEqual(await convert(fixture(`picture-${count}`), "bytes", "rtf"), await convert(fixture(`plain-${count}`), "bytes", "rtf"));
});

for (const failure of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`preserves picture source, destination and scratch cleanup on ${failure}`, async t => {
  const input = fixture("picture-pair"), previous = encode("previous DOCX"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error(failure), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    if (decode(bytes).includes("<w:picture/>")) {
      reached = true;
      if (failure === "storage failure") throw reason;
      if (failure === "cancel storage") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: backing, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (failure === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(failure), diagnostic);}
    else await assert.rejects(pending, error => failure === "output limit" ? error instanceof RangeError : error === reason);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
