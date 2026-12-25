import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import origins from "./fixtures/odt-named-parent/origins.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const span = (body: string, name = "Named") => `<text:span text:style-name="${name}">${body}</text:span>`;
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="text"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(body: string, family = "Arial", face = "regular", named = style("Named"), automatic = "") {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Auto", "", "Named")}${style("Alias", "", "Named")}${style("Empty")}${automatic}</office:automatic-styles><office:body><office:text><text:p text:style-name="Base">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="12.5pt" fo:font-weight="${face.includes("bold") ? "bold" : "normal"}" fo:font-style="${face.includes("italic") ? "italic" : "normal"}" fo:color="#3466A3"/></style:style>${named}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {},
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded actual @matbee/libreoffice-converter 2.7.2, LibreOfficeDev
// 24.8.8.0.0 WASM; wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// All twelve named-parent glyph traces equal direct named traces. The small
// Times bold-italic raster residue also exists directly; this tests origins.
for (const reference of origins) it(`retains recorded automatic-to-named origins: ${reference.family} ${reference.face}`, async () => {
  const displays = [];
  for (const name of [undefined, "Empty", "Named", "Auto"]) {
    const display = await convert(document(name ? `Before${span("Test", name)}After` : "BeforeTestAfter", reference.family, reference.face));
    displays.push(display);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
    assert.equal(display.paths.length, 0);
    assert.equal(display.images.length, 0);
    const expected = name === "Named" || name === "Auto" ? reference.named : reference.flat;
    for (const [i, glyph] of display.glyphs.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - expected[i]!) < 0.00005, `${name ?? "flat"} ${glyph.unicode}: ${glyph.matrix[4]} vs ${expected[i]}`);
      assert.ok(Math.abs(792 - glyph.baselineY - reference.y) < 0.00005);
      // The recorded extractor truncates some long PostScript names.
      assert.ok(glyph.fontName.split("+").at(-1)!.startsWith(reference.font));
      assert.equal(glyph.fontSize, 12.5);
      assert.deepEqual(Object.values(glyph.color!).map(value => Math.round(value * 255)), [52, 102, 163]);
    }
  }
  assert.deepEqual(displays[3], displays[2]);
});

for (const properties of ["", 'fo:font-family="Times New Roman" fo:font-size="9pt" fo:font-weight="bold" fo:font-style="italic" style:text-underline-style="solid"'])
it(`preserves inherited properties and nominal adjacent/nested boundaries (${properties ? "formatted" : "empty"})`, async () => {
  const named = style("Ancestor", properties) + style("Named", "", "Ancestor") + style("Other", "", "Ancestor");
  const automatic = style("OtherAuto", "", "Other") + style("Chain", "", "Auto");
  for (const [direct, inherited] of [
    [span("Test"), span("Test", "Chain")],
    [span("Te") + span("st"), span("Te", "Auto") + span("st", "Alias")],
    [span("Te") + span("st", "Other"), span("Te", "Auto") + span("st", "OtherAuto")],
    [span(`Te${span("s")}t`), span(`Te${span("s", "Alias")}t`, "Auto")],
    [span(`Te${span("s", "Other")}t`), span(`Te${span("s", "OtherAuto")}t`, "Auto")],
    [span("Te") + span("st", "Ancestor"), span("Te", "Auto") + span("st", "Ancestor")]
  ]) {
    const expected = await convert(document(`Before${direct}After`, "Arial", "regular", named, automatic));
    const actual = await convert(document(`Before${inherited}After`, "Arial", "regular", named, automatic));
    assert.deepEqual(actual, expected);
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
    if (properties) {
      for (const glyph of actual.glyphs.slice(6, 10)) {
        assert.equal(glyph.fontName.split("+").at(-1), "LiberationSerif-BoldItalic");
        assert.equal(glyph.fontSize, 9);
      }
      assert.ok(actual.paths.length > 0);
      for (const glyph of [...actual.glyphs.slice(0, 6), ...actual.glyphs.slice(10)]) {
        assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
        assert.equal(glyph.fontSize, 12.5);
      }
    }
  }
});

it("resolves named identity even when the automatic style supplies every font property", async () => {
  const properties = 'fo:font-family="Arial" fo:font-size="12.5pt" fo:font-weight="normal" fo:font-style="normal" fo:language="en" fo:text-transform="none" fo:font-variant="normal" style:text-scale="100%" style:letter-kerning="false" fo:letter-spacing="normal" style:font-relief="none" fo:text-shadow="none" style:text-outline="false" text:display="true" style:text-position="0 100%" style:text-line-through-mode="continuous" style:text-underline-mode="continuous" style:text-overline-mode="continuous" style:text-combine="none" style:text-rotation-angle="0" style:text-emphasize="none" style:text-overline-style="none" style:text-underline-style="none" style:text-line-through-style="none"';
  const direct = await convert(document(`Before${span("Te")}${span("st")}After`, "Arial", "regular", style("Named", properties)));
  const inherited = await convert(document(`Before${span("Te", "Complete")}${span("st")}After`, "Arial", "regular", style("Named", properties), style("Complete", properties, "Named")));
  assert.deepEqual(inherited, direct);
});

for (const cancel of [false, true]) it(`keeps inherited name chains in bounded paged storage (cancel=${cancel})`, async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const name = "é".repeat(8193), prefix = "é".repeat(8193);
  const nested = (text: string, name: string) => span(span(span(text, name), name), name);
  const source = `<office ${ns}><office:styles>${style(name)}${style("Other")}</office:styles><office:automatic-styles>${style("Auto", "", name)}${style("Alias", "", "Auto")}${style("Different", "", "Other")}</office:automatic-styles><office:text><text:p>${prefix}${nested("B", "Auto")}${nested("C", "Alias")}${span("D", "Different")}F</text:p></office:text></office>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage), read = storage.read.bind(storage);
  const hintRecords = new Set<number>(), reason = new Error("stop inherited hint comparison");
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
    }
    assert.ok(comparisons >= 2);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation", "cycle"] as const)
it(`preserves source and existing PDF on inherited-style ${failure}`, async () => {
  const input = document(`Before${span(span("Test", "Alias"), "Auto")}After`, "Arial", "regular", style("Named", "", failure === "cycle" ? "Auto" : ""));
  const original = input.slice(), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel inherited-style conversion");
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure === "cycle") {
      assert.equal((await operation()).exitCode, 1);
      assert.ok(diagnostic.includes("inheritance cycle"), diagnostic);
    } else await assert.rejects(operation, failure === "cancellation" ? error => error === reason
      : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
