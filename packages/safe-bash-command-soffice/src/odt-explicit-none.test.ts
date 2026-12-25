import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {SpanMap} from "./retained-office-xml.js";
import {retainOdtBlocks} from "./retained-odt-blocks.js";
import origins from "./fixtures/odt-explicit-none-origins.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const span = (body: string, name = "None") => `<text:span text:style-name="${name}">${body}</text:span>`;
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="text"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(body: string, family = "Arial", face = "regular", size = 12.5, paragraph = "", named = "") {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("None", 'style:text-underline-style="none"')}${style("Same", 'style:text-underline-type="none"')}${style("On", 'style:text-underline-style="solid"')}${style("Single", 'style:text-underline-style="none" style:text-underline-type="single"')}${style("Double", 'style:text-underline-style="solid" style:text-underline-type="double"')}${style("Empty")}${style("Child", "", "None")}${style("Auto", "", "Named")}</office:automatic-styles><office:body><office:text><text:p text:style-name="Base">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="${face === "bolditalic" ? "bold" : "normal"}" fo:font-style="${face === "bolditalic" ? "italic" : "normal"}" fo:color="#3466A3" ${paragraph}/></style:style>${named}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const display = page.evaluateDisplayList();
    return {paths: display.paths, images: display.images, glyphs: display.glyphs.map(({unicode, matrix, baselineY, fontName, fontSize, color, outline}) => ({unicode, matrix, baselineY, fontName, fontSize, color, outline}))};
  } finally {await fs.destroy();}
}

// Recorded actual @matbee/libreoffice-converter 2.7.2, LibreOfficeDev
// 24.8.8.0.0 WASM; wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// All 36 glyph traces, including the 24 flat/empty controls. The separate tiny
// Times bold-italic 12.5pt raster residue is not an origin discrepancy.
for (const reference of origins) for (const mode of ["flat", "empty", "none"] as const)
it(`retains recorded ${mode} origins: ${reference.family} ${reference.face} ${reference.size}`, async () => {
  const display = await convert(document(mode === "flat" ? "BeforeTestAfter" : `Before${span("Test", mode === "empty" ? "Empty" : "None")}After`, reference.family, reference.face, reference.size));
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  for (const [i, glyph] of display.glyphs.entries()) {
    const x = reference[mode === "none" ? "none" : "flat"][i]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.00005, `${glyph.unicode}[${i}]: ${glyph.matrix[4]} vs ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - reference.y) < 0.00005);
    assert.ok(glyph.fontName.split("+").at(-1)!.startsWith(reference.font));
    assert.ok(Math.abs(glyph.fontSize - reference.paintSize) < 0.00005);
    assert.deepEqual(Object.values(glyph.color!).map(value => Math.round(value * 255)), [52, 102, 163]);
  }
});

for (const name of ["None", "On"]) it(`joins adjacent and nested equivalent ${name} declarations`, async () => {
  const expected = await convert(document(`Before${span("Test", name)}After`));
  const alias = name === "None" ? "Same" : "Single";
  for (const body of [span("Te", name) + span("st", alias), span(`Te${span("s", alias)}t`, name), span(`Te${span("s", "Empty")}t`, name)]) {
    assert.deepEqual(await convert(document(`Before${body}After`)), expected);
  }
});

it("keeps inherited paragraph none distinct from an authored automatic declaration", async () => {
  const paragraph = 'style:text-underline-style="none"';
  const flat = await convert(document("BeforeTestAfter", "Arial", "regular", 12.5, paragraph));
  assert.deepEqual(await convert(document(`Before${span("Test", "Empty")}After`, "Arial", "regular", 12.5, paragraph)), flat);
  const explicit = await convert(document(`Before${span("Test")}After`));
  assert.deepEqual(await convert(document(`Before${span("Test")}After`, "Arial", "regular", 12.5, paragraph)), explicit);
  assert.deepEqual(await convert(document(`Before${span("Test", "Child")}After`)), explicit);
});

it("preserves named-parent identity with inherited none and automatic overrides", async () => {
  const named = style("Named", 'style:text-underline-style="none"');
  for (const body of [span("Te", "Auto") + span("st", "Named"), span(`Te${span("s", "Auto")}t`, "Auto"), span(`Te${span("s", "On")}t`, "Auto")]) {
    const direct = body.replaceAll('text:style-name="Auto"', 'text:style-name="Named"');
    assert.deepEqual(await convert(document(`Before${body}After`, "Arial", "regular", 12.5, "", named)), await convert(document(`Before${direct}After`, "Arial", "regular", 12.5, "", named)));
  }
});

for (const [body, expected] of [
  [span("Te") + span("st", "On"), [6, 8, 10]],
  [span(`Te${span("s", "On")}t`), [6, 8, 9, 10]],
  [span("Te", "On") + span("st", "Double"), [6, 8, 10]],
  [span(`Te${span("s", "Double")}t`, "On"), [6, 8, 9, 10]],
] as const) it(`retains different underline declaration boundaries: ${body}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const input = document(`Before${body}After`), xml = await openRetainedXml(toByteSource(readZipArchiveEntries(input).get("content.xml")!), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const boundaries = [];
    for await (const style of blocks.styles(blocks.snapshot(), 0)) if (style.portionStart !== undefined) boundaries.push(style.portionStart);
    assert.deepEqual(boundaries, expected);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const cancel of [false, true]) it(`keeps underline provenance paged and cancellable (cancel=${cancel})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const prefix = "é".repeat(8193), input = document(`${prefix}${span(`B${span("C", "Empty")}D`)}E`);
  const xml = await openRetainedXml(toByteSource(readZipArchiveEntries(input).get("content.xml")!), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), read = storage.read.bind(storage);
  const reason = new Error("stop underline hint retention");
  let spans = 0;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 200 && ++spans === 2 && cancel) controller.abort(reason);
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
    assert.equal(spans, 2);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps explicit-none conversion atomic on ${failure}`, async () => {
  const input = document(`Before${span(`Te${span("s", "Same")}t`)}After`), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel explicit-none conversion");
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
