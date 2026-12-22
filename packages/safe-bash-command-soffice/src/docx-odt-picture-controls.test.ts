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
import reference from "./fixtures/docx-odt-picture-controls/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-picture-controls/${name}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  return {parts, nodes, controls: nodes.filter(node => node.name === "loext:content-control"), images: nodes.filter(node => node.name === "draw:image")};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes", format = "odt") {
  const args = ["--headless", "--convert-to", format, "/input.docx"], original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const path = `/input.${format.split(":")[0]}`;
    return route === "bytes" ? files.get(path)! : await readFuseFile(fs, path);
  } finally {await fs.destroy();}
}
function check(output: Uint8Array, sample: typeof reference.cases[number], input: Uint8Array) {
  const {parts, nodes, controls, images} = inspect(output), source = readZipArchiveEntries(input);
  assert.deepEqual(controls.map(node => ({attributes: Object.fromEntries(node.attributes.map(a => [a.localName, a.value])), images: [...elements(node)].filter(child => child.name === "draw:image").length})), sample.controls);
  assert.equal(nodes.filter(node => node.name === "draw:frame").length, sample.images.length);
  assert.equal(images.length, sample.images.length);
  assert.equal([...parts.keys()].filter(path => path.startsWith("Pictures/")).length, sample.images.length);
  for (const [index, node] of images.entries()) {
    const bytes = parts.get(attr(node, "xlink:href")!)!, expected = sample.images[index]!;
    assert.deepEqual(bytes, source.get(`word/media/image${index + 1}.png`));
    assert.equal(hash(bytes), expected.fileSHA256);
    const bitmap = decodePngImage(bytes), rgb = new Uint8Array(bitmap.width * bitmap.height * 3);
    for (let pixel = 0; pixel < bitmap.width * bitmap.height; pixel++) rgb.set(bitmap.data.subarray(pixel * 4, pixel * 4 + 3), pixel * 3);
    assert.deepEqual([bitmap.width, bitmap.height], expected.size);
    assert.equal(hash(rgb), expected.rgbSHA256);
    if (controls.length) assert.equal([...elements(controls[index]!)].find(child => child.name === "draw:image"), node);
  }
}

// Compact recorded Writer XML/image results, without a live reference runtime.
for (const sample of reference.cases) it(`retains recorded picture ownership and pixels (${sample.name})`, async () => {
  const input = fixture(sample.name);
  assert.equal(hash(input), sample.sha256);
  check(await convert(input, "command"), sample, input);
});
for (const route of ["file", "bytes"] as const) it(`retains separate picture controls through ${route}`, async () => {
  const input = fixture("picture-pair"), sample = reference.cases.find(sample => sample.name === "picture-pair")!;
  check(await convert(input, route), sample, input);
});

it("keeps empty, adjacent and ordinary pictures separate with duplicate control identities", async t => {
  const parts = readZipArchiveEntries(fixture("picture-one")), xml = decode(parts.get("word/document.xml"));
  const control = xml.slice(xml.indexOf("<w:sdt>"), xml.indexOf("</w:sdt>") + "</w:sdt>".length);
  const run = control.slice(control.indexOf("<w:r>"), control.indexOf("</w:r>") + "</w:r>".length);
  const alias = "é".repeat(9000) + " &amp; &quot;月&quot;&#10;&#9;&#13;";
  const body = control.replace(run, "") + control.replace("Recipient picture 1", alias) + control + run;
  parts.set("word/document.xml", new TextEncoder().encode(xml.slice(0, xml.indexOf("<w:p>")) + `<w:p>${body}</w:p></w:body></w:document>`));
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const output = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts)), "bytes"));
  assert.deepEqual(output.controls.map(node => [...elements(node)].filter(child => child.name === "draw:image").length), [0, 1, 1]);
  assert.deepEqual(output.controls.map(node => attr(node, "loext:id")), ["12345", "12345", "12345"]);
  assert.equal(attr(output.controls[1]!, "loext:alias"), "é".repeat(9000) + ' & "月"\n\t\r');
  assert.equal(output.images.length, 3);
  assert.equal([...output.parts.keys()].filter(path => path.startsWith("Pictures/")).length, 1);
  assert.deepEqual(output.parts.get(attr(output.images[0]!, "xlink:href")!), parts.get("word/media/image1.png"));
});

it("binds independently replaced ODT image bytes to only the first picture", async () => {
  const output = await convert(fixture("picture-pair"), "bytes"), {parts, images} = inspect(output);
  const pixels = new Uint8Array(48 * 32 * 4);
  for (let i = 0; i < pixels.length; i += 4) {pixels[i + 2] = 255; pixels[i + 3] = 255;}
  parts.set(attr(images[0]!, "xlink:href")!, encodePng({width: 48, height: 32, data: pixels.slice()}));
  const files = new Map([["/original.odt", output], ["/edited.odt", createStoredZipArchive(Object.fromEntries(parts))]]);
  const format = `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: "true"}, UseLosslessCompression: {type: "boolean", value: "true"}, ReduceImageResolution: {type: "boolean", value: "false"}})}`;
  const result = await runSofficeCli(["--convert-to", format, "/original.odt", "/edited.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const original = PdfDocument.load(files.get("/original.pdf")!), edited = PdfDocument.load(files.get("/edited.pdf")!);
  assert.deepEqual(edited.getFormFields(), []);
  const before = original.getPage(0).evaluateDisplayList(), after = edited.getPage(0).evaluateDisplayList();
  assert.equal(after.images.length, 2);
  assert.deepEqual(after.images[0]!.decodedRgba, pixels);
  assert.notDeepEqual(before.images[0]!.decodedRgba, pixels);
  assert.deepEqual(after.images[1], before.images[1]);
  assert.deepEqual(after.glyphs, before.glyphs);
});

it("preserves the original picture controls on direct DOCX output", async () => {
  const input = fixture("picture-pair");
  assert.deepEqual(await convert(input, "command", "docx"), input);
});
for (const count of ["one", "pair"]) it(`keeps ${count} picture controls out of PDF forms without changing their rendering`, async () => {
  const format = `pdf:writer_pdf_Export:${JSON.stringify({ExportFormFields: {type: "boolean", value: "true"}, UseLosslessCompression: {type: "boolean", value: "true"}, ReduceImageResolution: {type: "boolean", value: "false"}})}`;
  const wrapped = PdfDocument.load(await convert(fixture(`picture-${count}`), "bytes", format));
  const plain = PdfDocument.load(await convert(fixture(`plain-${count}`), "bytes", format));
  assert.deepEqual(wrapped.getFormFields(), []);
  assert.deepEqual(wrapped.getPage(0).evaluateDisplayList(), plain.getPage(0).evaluateDisplayList());
});

for (const failure of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`preserves picture source, destination and scratch cleanup on ${failure}`, async t => {
  const input = fixture("picture-pair"), previous = new TextEncoder().encode("previous ODT"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error(failure), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    if (decode(bytes).includes("loext:picture=")) {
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
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: backing, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (failure === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(failure), diagnostic);}
    else await assert.rejects(pending, error => failure === "output limit" ? error instanceof RangeError : error === reason);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
