import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, styles = "", pageHeight = 792, pageWidth = 612) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style>${styles}</office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="${pageWidth}pt" fo:page-height="${pageHeight}pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    let stderr = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, signal: new AbortController().signal, command: "soffice", ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0:
// ordinary runs collapse independently of explicit counted spaces, including
// raw spaces before and after a terminal text:s. No live renderer is required.
const before = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756];
const after = [0, 7.992, 11.316, 14.64, 21.312];
for (const sample of [
  {name: "raw one", body: "Before After", spaces: 1, tail: true},
  {name: "raw two", body: "Before  After", spaces: 1, tail: true},
  {name: "counted two", body: 'Before<text:s text:c="2"/>After', spaces: 2, tail: true},
  {name: "counted three only", body: 'Before<text:s text:c="3"/>', spaces: 3},
  {name: "raw two before counted three", body: 'Before  <text:s text:c="3"/>', spaces: 4},
  {name: "raw two after counted three", body: 'Before<text:s text:c="3"/>  ', spaces: 4},
  {name: "raw two around counted three", body: 'Before  <text:s text:c="3"/>  ', spaces: 5},
]) it(`retained ODT matches recorded ${sample.name} glyphs`, async () => {
  const pdf = await convert(document(sample.body)), page = pdf.getPage(0);
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1); assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before" + " ".repeat(sample.spaces) + (sample.tail ? "After" : ""));
  const origins = [...before, ...Array.from({length: sample.spaces}, (_, index) => 107.428 + index * 3.324),
    ...(sample.tail ? after.map(x => 107.428 + sample.spaces * 3.324 + x) : [])];
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.0001, `${index}: ${glyph.matrix[4]}`);
    assert.ok(Math.abs(page.height - glyph.matrix[5] - 83.25) < 0.0001);
    if (glyph.unicode === " ") assert.ok(Math.abs(glyph.advanceWidth - 3.324) < 0.0001);
  }
});

it("retained ODT carries raw-space normalization across nested and equivalent spans with styled UTF-8 offsets", async () => {
  const styles = '<style:style style:name="Blue" style:family="text"><style:text-properties fo:font-size="24pt" fo:color="#0000ff"/></style:style><style:style style:name="SameBlue" style:family="text"><style:text-properties fo:font-size="24pt" fo:color="#0000ff"/></style:style>';
  const actual = await convert(document('  éBefore<text:span text:style-name="Blue">  <text:span> </text:span></text:span><text:span text:style-name="SameBlue">  After</text:span>  fin  ', styles));
  const expected = await convert(document('éBefore<text:span text:style-name="Blue"> After</text:span> fin ', styles));
  assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs, expected.getPage(0).evaluateDisplayList().glyphs);
});

it("retained ODT keeps wrapping and pagination after collapsing internal raw spaces", async () => {
  const body = Array.from({length: 7}, () => "Before  After  Before  After  ").join('</text:p><text:p text:style-name="P">');
  const actual = await convert(document(body, "", 240, 250));
  const expected = await convert(document(body.replaceAll("  ", " "), "", 240, 250));
  assert.ok(actual.pageCount > 1); assert.equal(actual.pageCount, expected.pageCount);
  for (let index = 0; index < actual.pageCount; index++) assert.deepEqual(actual.getPage(index).evaluateDisplayList().glyphs, expected.getPage(index).evaluateDisplayList().glyphs);
});

for (const cancel of [false, true]) it(`normalizes retained raw spaces, CR, LF and TAB across storage chunks with cancellation=${cancel}`, async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const source = `<office><office:text><text:p>éBefore${" \r\n\t".repeat(16385)}<text:span> \r\n\t After</text:span></text:p></office:text></office>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage);
  const reason = new Error("stop raw normalization");
  let compacted = false;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 9 && new TextDecoder().decode(bytes) === "éBefore ") {
      compacted = true;
      if (cancel) controller.abort(reason);
    }
    return write(position, bytes);
  };
  try {
    const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    if (cancel) await assert.rejects(operation, error => error === reason);
    else {
      await operation;
      let text = "";
      for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) text += new TextDecoder().decode(bytes);
      assert.equal(text, "éBefore After");
    }
    assert.equal(compacted, true);
  } finally { await xml.close(); await storage.close(); await fs.destroy(); }
});

it("folds lexical whitespace while keeping explicit controls separate", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const source = '<office><office:text><text:p>A  <text:s text:c="2"/>  B\n\nC\t\tD <text:line-break/> E <text:tab/> F</text:p></office:text></office>';
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal);
  try {
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let text = "";
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) text += new TextDecoder().decode(bytes);
    assert.equal(text, "A    B C D \n E \t F");
  } finally { await xml.close(); await storage.close(); await fs.destroy(); }
});
