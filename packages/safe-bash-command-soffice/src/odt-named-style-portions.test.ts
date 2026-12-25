import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const span = (body: string, name = "Mark") => `<text:span text:style-name="${name}">${body}</text:span>`;
function document(body: string, family: string, strike = false, explicit = false) {
  const properties = `${strike ? ' style:text-line-through-style="solid" style:text-line-through-type="single"' : ""}${explicit ? ` fo:font-family="${family}" fo:font-size="8pt"` : ""}`;
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Auto" style:family="text"><style:text-properties/></style:style></office:automatic-styles><office:body><office:text><text:p>${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="8pt" fo:color="#3466A3"/></style:default-style>${["Mark", "Other"].map(name => `<style:style style:name="${name}" style:family="text"><style:text-properties${properties}/></style:style>`).join("")}<style:style style:name="Child" style:family="text" style:parent-style-name="Mark"><style:text-properties/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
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
// The same named-hint origins apply with and without single strike.
const references = [
  {family: "Arial", font: "LiberationSans", y: 61.5, joined: [54.1, 59.45, 64.778, 70.55], split: [54.1, 59.45, 64.8, 70.6]},
  {family: "Times New Roman", font: "LiberationSerif", y: 61.5, joined: [54.1, 59.9, 65.228, 70.55], split: [54.1, 59.9, 65.25, 70.6]},
  {family: "Courier New", font: "LiberationMono", y: 60.65, joined: [54.1, 58.9, 63.7, 68.5], split: [54.1, 58.9, 63.7, 68.5]}
];
for (const route of ["command", "sync"] as const) for (const reference of references) for (const strike of [false, true])
for (const sample of [
  {name: "one", body: `A${span("BC")}D`, split: false},
  {name: "adjacent same", body: `A${span("B")}${span("C")}D`, split: false},
  {name: "adjacent different", body: `A${span("B")}${span("C", "Other")}D`, split: true},
  {name: "nested same", body: `A${span(`B${span("C")}`)}D`, split: true},
  {name: "nested child", body: `A${span(`B${span("C", "Child")}`)}D`, split: true}
]) it(`ODT named hints: ${route}, ${reference.family}, strike=${strike}, ${sample.name}`, async () => {
  const display = await convert(document(sample.body, reference.family, strike), route);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABCD");
  assert.equal(display.images.length, 0);
  for (const [i, glyph] of display.glyphs.entries()) {
    const expected = (sample.split ? reference.split : reference.joined)[i]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected) < 0.00005, `${glyph.unicode}: ${glyph.matrix[4]} vs ${expected}`);
    assert.ok(Math.abs(792 - glyph.baselineY - reference.y) < 0.00005);
    assert.equal(glyph.fontName.split("+").at(-1), reference.font);
    assert.equal(glyph.fontSize, 8);
    assert.deepEqual(Object.values(glyph.color!).map(value => Math.round(value * 255)), [52, 102, 163]);
  }
  if (!strike) assert.equal(display.paths.length, 0);
  else {
    const strokes = sample.split
      ? reference.family === "Arial" ? [[59.45, 64.75], [64.8, 70.5]]
        : reference.family === "Times New Roman" ? [[59.9, 65.2], [65.25, 70.55]] : [[58.9, 63.7], [63.7, 68.5]]
      : reference.family === "Arial" ? [[59.45, 70.55]] : reference.family === "Times New Roman" ? [[59.9, 70.5]] : [[58.9, 68.5]];
    assert.equal(display.paths.length, strokes.length);
    for (const [i, path] of display.paths.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - strokes[i]![0]!) < 0.00005);
      assert.ok(Math.abs(end.x - strokes[i]![1]!) < 0.00005);
      assert.ok(Math.abs(792 - start.y - (reference.family === "Courier New" ? 58.85 : 59.4)) < 0.00005);
      assert.equal(start.y, end.y);
      assert.equal(path.strokeWidth, reference.family === "Courier New" ? 0.6 : 0.4);
      assert.deepEqual(path.strokeColor, display.glyphs[1]!.color);
    }
  }
});

// Whole-run controls can have a pre-existing 0.008pt PDF glyph serialization
// residual while raster-exact. Preserve them by exact comparison to plain;
// do not relax the recorded named-edge assertions above.
for (const route of ["command", "sync"] as const) for (const {family, joined} of references)
it(`ODT named styles preserve continuous controls: ${route}, ${family}`, async () => {
  const glyphs = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, ...g.matrix.map(value => Number(value.toFixed(9))), g.color]);
  const plain = await convert(document("ABCD", family), route);
  for (const body of [span("ABCD"), "A<text:span>BC</text:span>D", `A${span("BC", "Auto")}D`]) {
    const actual = await convert(document(body, family), route);
    assert.deepEqual(glyphs(actual), glyphs(plain));
    assert.deepEqual(actual.paths, plain.paths);
  }
  const explicit = await convert(document(`A${span("BC")}D`, family, false, true), route);
  for (const [i, glyph] of explicit.glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - joined[i]!) < 0.00005);
});

for (const cancel of [false, true]) it(`compares named hint chains in paged storage with UTF-8 offsets (cancel=${cancel})`, async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const {odtPdfBlocks} = await import("./odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const prefix = "é".repeat(8193), nested = (text: string) => span(span(span(text)));
  const source = `<office ${ns}><office:styles>${["Mark", "Other"].map(name => `<style:style style:name="${name}" style:family="text"><style:text-properties/></style:style>`).join("")}</office:styles><office:text><text:p>${prefix}${nested("B")}${nested("C")}${span("D", "Other")}F</text:p></office:text></office>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), read = storage.read.bind(storage);
  const hintRecords = new Set<number>(), reason = new Error("stop named hint comparison");
  let comparisons = 0;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 200) hintRecords.add(position + 88);
    return write(position, bytes);
  };
  storage.read = async (position, size) => {
    assert.ok(size <= 16384);
    if (size === 16 && hintRecords.has(position) && ++comparisons === 2 && cancel) controller.abort(reason);
    return read(position, size);
  };
  try {
    const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    if (cancel) await assert.rejects(operation, error => error === reason);
    else {
      await operation;
      const boundaries = [];
      for await (const style of blocks.styles(blocks.snapshot(), 0)) if (style.portionStart !== undefined) boundaries.push(style.portionStart);
      assert.deepEqual(boundaries, [encode(prefix).length, encode(prefix).length + 2, encode(prefix).length + 3]);
      const [block] = odtPdfBlocks(encode(source), new Map());
      assert.equal(block!.text, prefix + "BCDF");
      assert.deepEqual(block!.portionBoundaries, [prefix.length, prefix.length + 2, prefix.length + 3]);
    }
    assert.ok(comparisons >= 2);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps named style conversion atomic on ${failure}`, async () => {
  const input = document(`A${span("B")}${span(`C${span("D")}`)}E`, "Arial"), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel named style conversion");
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
