import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const span = (body: string, name = "Probe") => `<text:span text:style-name="${name}">${body}</text:span>`;
function document(body: string, family: string, middle: string, extra = "") {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Probe" style:family="text"><style:text-properties fo:font-family="${middle}"/></style:style><style:style style:name="Empty" style:family="text"><style:text-properties/></style:style>${extra}</office:automatic-styles><office:body><office:text><text:p text:style-name="Base">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="12.5pt" fo:font-weight="normal" fo:font-style="normal" style:font-kerning="false"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" = "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  const files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {},
      signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "command failed");
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(route === "sync" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(e => "/" + new TextDecoder().decode(e.name)).sort(), ["/input.odt", "/input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded actual @matbee/libreoffice-converter 2.7.2, LibreOfficeDev
// 24.8.8.0.0 WASM; wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Glyph origins are from the recorded PDFs, including the eight continuous controls.
const references = [
  {"kind": "family", "family": "Arial", "middle": "Arial", "spaced": false, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.4, 86.725, 89.5, 96.45, 99.225, 106.2, 113.14999, 120.09999, 126.34999]},
  {"kind": "family", "family": "Arial", "middle": "Arial", "spaced": true, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.375, 81.85, 90.175, 92.95, 99.89999, 102.675, 109.65, 113.1125, 120.0625, 127.0125, 133.2625]},
  {"kind": "family", "family": "Arial", "middle": "Times New Roman", "spaced": false, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.4, 85.35001, 88.81251, 94.35001, 97.81251, 104.1, 111.05, 118.0, 124.25]},
  {"kind": "family", "family": "Arial", "middle": "Times New Roman", "spaced": true, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.375, 81.85, 88.8, 92.2625, 97.8, 101.2625, 107.55, 111.0125, 117.96251, 124.91251, 131.16251]},
  {"kind": "family", "family": "Times New Roman", "middle": "Arial", "spaced": false, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 85.325, 88.1, 95.05, 97.825, 104.8, 112.425, 117.9625, 122.825]},
  {"kind": "family", "family": "Times New Roman", "middle": "Arial", "spaced": true, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 80.15, 88.475, 91.25, 98.2, 100.975, 107.95, 111.075, 118.7, 124.2375, 129.09999]},
  {"kind": "family", "family": "Times New Roman", "middle": "Times New Roman", "spaced": false, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 83.95, 87.4125, 92.95, 96.4125, 102.7, 110.325, 115.8625, 120.725]},
  {"kind": "family", "family": "Times New Roman", "middle": "Times New Roman", "spaced": true, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 80.15, 87.10001, 90.56251, 96.10001, 99.56251, 105.85, 108.975, 116.6, 122.1375, 127.0]},
  {"kind": "empty", "family": "Arial", "middle": "Arial", "spaced": false, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.375, 86.7, 89.475, 96.425, 99.2, 106.15001, 113.10001, 120.05, 126.3]},
  {"kind": "flat", "family": "Arial", "middle": "Arial", "spaced": false, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.375, 86.7, 89.475, 96.425, 99.2, 106.15001, 113.10001, 120.05, 126.3]},
  {"kind": "empty", "family": "Arial", "middle": "Arial", "spaced": true, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.375, 81.8375, 90.1625, 92.9375, 99.8875, 102.6625, 109.6125, 113.075, 120.02501, 126.97501, 133.22501]},
  {"kind": "flat", "family": "Arial", "middle": "Arial", "spaced": true, "x": [54.1, 61.725, 64.5, 68.6625, 74.9125, 78.375, 81.8375, 90.1625, 92.9375, 99.8875, 102.6625, 109.6125, 113.075, 120.02501, 126.97501, 133.22501]},
  {"kind": "empty", "family": "Times New Roman", "middle": "Times New Roman", "spaced": false, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 83.95, 87.4125, 92.95, 96.4125, 102.6625, 110.2875, 115.825, 120.6875]},
  {"kind": "flat", "family": "Times New Roman", "middle": "Times New Roman", "spaced": false, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 83.95, 87.4125, 92.95, 96.4125, 102.6625, 110.2875, 115.825, 120.6875]},
  {"kind": "empty", "family": "Times New Roman", "middle": "Times New Roman", "spaced": true, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 80.125, 87.075, 90.5375, 96.075, 99.5375, 105.7875, 108.9125, 116.5375, 122.075, 126.9375]},
  {"kind": "flat", "family": "Times New Roman", "middle": "Times New Roman", "spaced": true, "x": [54.1, 61.05, 64.5125, 68.675, 73.5375, 77.0, 80.125, 87.075, 90.5375, 96.075, 99.5375, 105.7875, 108.9125, 116.5375, 122.075, 126.9375]},
];
for (const reference of references) it(`ODT authored family: ${reference.kind}, ${reference.family} to ${reference.middle}, spaces=${reference.spaced}`, async () => {
  const gap = reference.spaced ? " " : "", text = `First${gap}Plain${gap}Last`;
  const body = reference.kind === "flat" ? text : `First${gap}${span("Plain", reference.kind === "empty" ? "Empty" : "Probe")}${gap}Last`;
  const display = await convert(document(body, reference.family, reference.middle));
  assert.equal(display.glyphs.map(g => g.unicode).join(""), text);
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  for (const [i, glyph] of display.glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - reference.x[i]!) < 0.00005, `${i} ${glyph.unicode}: ${glyph.matrix[4]} vs ${reference.x[i]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - 65.7) < 0.00005);
    const family = i >= 5 + gap.length && i < 10 + gap.length ? reference.middle : reference.family;
    assert.equal(glyph.fontName.split("+").at(-1), family === "Arial" ? "LiberationSans" : "LiberationSerif");
    assert.equal(glyph.fontSize, 12.5);
  }
});

const geometry = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g =>
  [g.unicode, g.fontName, g.fontSize, ...g.matrix.map(value => Number(value.toFixed(9))), g.color]);

// These rearrangements preserve the recorded three portions; they do not invent
// oracle coordinates for additional boundaries or change named-style semantics.
for (const family of ["Arial", "Times New Roman"]) it(`retains nested, inherited and reset family portions in ${family}`, async () => {
  const other = family === "Arial" ? "Times New Roman" : "Arial";
  const baseline = await convert(document(`First${span("Plain")}Last`, family, other));
  for (const body of [
    `First${span(span("Plain", "Empty"))}Last`,
    `First${span("Plain", "Child")}Last`,
    `First${span("Plain", "Alias")}Last`,
    span(`First${span("Plain")}Last`, "Reset")
  ]) {
    const actual = await convert(document(body, family, other,
      `<style:style style:name="Child" style:family="text" style:parent-style-name="Probe"><style:text-properties/></style:style>`
      + `<style:font-face style:name="Face" fo:font-family="${other}"/><style:style style:name="Alias" style:family="text"><style:text-properties style:font-name="Face"/></style:style>`
      + `<style:style style:name="Reset" style:family="text"><style:text-properties fo:font-family="${family}"/></style:style>`));
    assert.deepEqual(geometry(actual), geometry(baseline));
    assert.deepEqual(actual.paths, baseline.paths);
  }
  const equal = await convert(document(`First${span("Plain")}Last`, family, family));
  // Separate sibling declarations surround an undeclared middle; all families
  // are equal, but the same two authored edges still delimit the three portions.
  const siblings = await convert(document(`${span("First")}Plain${span("Last")}`, family, family));
  const nested = await convert(document(span(`First${span("Plain")}Last`), family, family));
  assert.deepEqual(geometry(siblings), geometry(equal));
  const continuous = await convert(document(span("FirstPlainLast"), family, family));
  assert.deepEqual(geometry(nested), geometry(continuous));
  const adjacent = await convert(document(`${span("First")}${span("Plain", "Same")}${span("Last")}`, family, family,
    `<style:style style:name="Same" style:family="text"><style:text-properties fo:font-family="${family}"/></style:style>`));
  assert.deepEqual(geometry(adjacent), geometry(continuous));
});

it("leaves the sync route and non-font automatic spans continuous", async () => {
  const body = `First${span("Plain")}Last`;
  const sync = await convert(document(body, "Arial", "Arial"), "sync");
  const flat = await convert(document("FirstPlainLast", "Arial", "Arial"), "sync");
  assert.deepEqual(geometry(sync), geometry(flat));
  for (const properties of ['style:letter-kerning="true"', 'fo:letter-spacing="0.5pt"', 'style:text-scale="125%"']) {
    const extra = `<style:style style:name="Format" style:family="text"><style:text-properties ${properties}/></style:style>`;
    const plain = await convert(document(span("AV To", "Format"), "Arial", "Arial", extra));
    const authored = await convert(document(span(span("AV To"), "Format"), "Arial", "Arial", extra));
    assert.deepEqual(geometry(authored), geometry(plain));
  }
});

it("retains family edges with bounded paged storage and UTF-8 byte offsets", async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const prefix = "é".repeat(8193);
  const source = `<office ${ns}><office:automatic-styles><style:style style:name="Probe" style:family="text"><style:text-properties fo:font-family="Arial"/></style:style><style:style style:name="Empty" style:family="text"/></office:automatic-styles><office:text><text:p>${prefix}${span(`B${span("C", "Empty")}D`)}E</text:p></office:text></office>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), read = storage.read.bind(storage);
  storage.write = async (position, bytes) => { assert.ok(bytes.length <= 16384); return write(position, bytes); };
  storage.read = async (position, size) => { assert.ok(size <= 16384); return read(position, size); };
  try {
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const boundaries = [];
    for await (const style of blocks.styles(blocks.snapshot(), 0)) if (style.portionStart !== undefined) boundaries.push(style.portionStart);
    assert.deepEqual(boundaries, [encode(prefix).length, encode(prefix).length + 3]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps family portion conversion atomic on ${failure}`, async () => {
  const input = document(`First${span(span("Plain"))}Last`, "Arial", "Times New Roman"), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel family portion conversion");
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

for (const cancel of [false, true]) it(`compares long authored families in bounded chunks (cancel=${cancel})`, async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1), family = "Z".repeat(16385);
  const source = `<office ${ns}><office:automatic-styles>${["Probe", "Same", "Different"].map(name => `<style:style style:name="${name}" style:family="text"><style:text-properties fo:font-family="${name === "Different" ? family.slice(0, -1) + "Y" : family}"/></style:style>`).join("")}</office:automatic-styles><office:text><text:p>X${span("A")}${span("B", "Same")}${span("C", "Different")}D</text:p></office:text></office>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), read = storage.read.bind(storage);
  const reason = new Error("stop family comparison");
  let spans = 0, comparisons = 0;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 200) spans++;
    return write(position, bytes);
  };
  storage.read = async (position, size) => {
    assert.ok(size <= 16384);
    const bytes = await read(position, size);
    if (spans >= 2 && size === 16384 && bytes.every(byte => byte === 90)) {
      comparisons++;
      if (cancel) controller.abort(reason);
    }
    return bytes;
  };
  try {
    const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    if (cancel) await assert.rejects(operation, error => error === reason);
    else {
      await operation;
      const boundaries = [];
      for await (const style of blocks.styles(blocks.snapshot(), 0)) if (style.portionStart !== undefined) boundaries.push(style.portionStart);
      assert.deepEqual(boundaries, [1, 3, 4]);
    }
    assert.ok(comparisons > 0);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
