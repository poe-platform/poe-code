import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import references from "./fixtures/odt-size-portions/reference.json" with {type: "json"};

const fixture = (name: string) => readFileSync(new URL(`./fixtures/odt-size-portions/${name}`, import.meta.url));
// Actual @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Exact inputs and compact recorded glyph traces; no reference runtime in tests.
async function convert(input: Uint8Array) {
  const original = Uint8Array.from(input), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {},
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(Uint8Array.from(input), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}
for (const reference of references) it(`ODT automatic size portions: ${reference.name}`, async () => {
  const display = await convert(fixture(reference.name + ".odt"));
  assert.equal(display.images.length, 0);
  assert.equal(display.paths.length, 0);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), reference.text);
  for (const [index, glyph] of display.glyphs.entries()) {
    const x = reference.x[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.00005, `${glyph.unicode}[${index}] x: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - reference.y) < 0.00005);
    assert.equal(glyph.fontSize, reference.sizes[index]);
    assert.equal(glyph.fontName.split("+").at(-1), reference.font);
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const span = (text: string, style = "Probe") => `<text:span text:style-name="${style}">${text}</text:span>`;
function document(body: string, size = 12, middle = size) {
  const entries = readZipArchiveEntries(fixture(`size-Arial-${size}-to-Arial-${middle}-spaces0.odt`));
  entries.set("content.xml", encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Probe" style:family="text"><style:text-properties fo:font-size="${middle}pt"/></style:style><style:style style:name="BaseSize" style:family="text"><style:text-properties fo:font-size="${size}pt"/></style:style><style:style style:name="Child" style:family="text" style:parent-style-name="Probe"/><style:style style:name="Empty" style:family="text"><style:text-properties/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Base">${body}</text:p></office:text></office:body></office:document-content>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}
function sameGeometry(actual: Awaited<ReturnType<typeof convert>>, expected: Awaited<ReturnType<typeof convert>>) {
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), expected.glyphs.map(g => g.unicode).join(""));
  assert.deepEqual(actual.paths, expected.paths);
  assert.deepEqual(actual.images, expected.images);
  for (const [i, glyph] of actual.glyphs.entries()) {
    const wanted = expected.glyphs[i]!;
    assert.equal(glyph.fontName, wanted.fontName);
    assert.equal(glyph.fontSize, wanted.fontSize);
    assert.deepEqual(glyph.color, wanted.color);
    glyph.matrix.forEach((value, index) => assert.ok(Math.abs(value - wanted.matrix[index]!) < 1e-9, `${i}, matrix ${index}: ${value} vs ${wanted.matrix[index]}`));
  }
}
for (const size of [12, 12.5]) for (const middle of [size, 18])
it(`coalesces sibling/nested size hints and restores inherited/reset geometry at ${size}/${middle}pt`, async () => {
  const expected = await convert(fixture(`size-Arial-${size}-to-Arial-${middle}-spaces0.odt`));
  for (const body of [
    `First${span("Pl")}${span("ain")}Last`,
    `First${span(`Pl${span("ai")}n`)}Last`,
    `First${span("Plain", "Child")}Last`,
    `First${span(`Pl${span("ai", "Empty")}n`)}Last`,
    span(`First${span("Plain")}Last`, "BaseSize")
  ]) {
    // In the equal-size outer case all three words have one continuous hint.
    const reference = middle === size && body.startsWith("<text:span")
      ? await convert(document(span("FirstPlainLast"), size, middle)) : expected;
    sameGeometry(await convert(document(body, size, middle)), reference);
  }
  if (middle === size) sameGeometry(await convert(document(`${span("First")}Plain${span("Last")}`, size, middle)), expected);
});

it("keeps anonymous and empty automatic wrappers continuous inside a declared size", async () => {
  const expected = await convert(document("FirstPlainLast"));
  sameGeometry(await convert(document(span("FirstPlainLast"))), expected);
  for (const body of [span(`First<text:span>Plain</text:span>Last`), span(`First${span("Plain", "Empty")}Last`)])
    sameGeometry(await convert(document(body)), expected);
});

it("leaves synchronous size rendering unchanged", () => {
  const displays = [];
  for (const body of ["FirstPlainLast", `First${span("Plain")}Last`]) {
    const input = document(body), files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    displays.push(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList());
  }
  sameGeometry(displays[0]!, displays[1]!);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps automatic size output atomic on ${failure}`, async () => {
  const input = document(span(`First${span("Plain")}Last`, "BaseSize"), 12, 18), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel size portions");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const cancel of [false, true]) it(`retains size declaration presence in bounded paged span records (cancel=${cancel})`, async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const prefix = "é".repeat(8193), input = document(`${prefix}${span(`B${span("C", "Empty")}D`)}E`);
  const xml = await openRetainedXml(toByteSource(readZipArchiveEntries(input).get("content.xml")!), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), read = storage.read.bind(storage);
  const reason = new Error("stop size hint retention");
  let savedSizeHints = 0;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 200 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(8) < 0) {
      savedSizeHints++;
      if (cancel) controller.abort(reason);
    }
    return write(position, bytes);
  };
  storage.read = async (position, size) => {assert.ok(size <= 16384); return read(position, size);};
  try {
    const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    if (cancel) await assert.rejects(operation, error => error === reason);
    else {
      await operation;
      const boundaries = [];
      for await (const style of blocks.styles(blocks.snapshot(), 0)) if (style.portionStart !== undefined) boundaries.push(style.portionStart);
      assert.deepEqual(boundaries, [encode(prefix).length, encode(prefix).length + 3]);
    }
    assert.equal(savedSizeHints, 1);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
