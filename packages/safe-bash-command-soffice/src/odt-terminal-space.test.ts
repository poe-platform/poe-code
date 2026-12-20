import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { odtPdfBlocks } from "./odt-blocks.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, styles = "", pageHeight = 792, pageWidth = 612) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style>${styles}</office:automatic-styles><office:body><office:text>\n  <text:p text:style-name="P">${body}</text:p>\n</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="${pageWidth}pt" fo:page-height="${pageHeight}pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), args = ["--convert-to", "pdf", "/input.odt"];
  if (route === "sync") {
    const files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    assert.deepEqual(files.get("/input.odt"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    let stderr = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, signal: new AbortController().signal, command: "soffice", ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Compact actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0 records:
// Arial 12pt, 72pt margins; plain and middle are identical original controls.
const origins = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428, 110.752, 118.744, 122.068, 125.392, 132.064, 136.06, 139.384, 142.708, 146.032];
const records = [
  {name: "plain", body: "Before After", text: "Before After"},
  {name: "middle", body: "Before After", text: "Before After"},
  {name: "ordinary terminal", body: "Before After ", text: "Before After "},
  {name: "counted one", body: "Before After<text:s/>", text: "Before After "},
  {name: "counted three", body: 'Before After<text:s text:c="3"/>', text: "Before After   "},
  // Normalization controls derive from the recorded glyphs and advances.
  {name: "ordinary then counted", body: 'Before After <text:s text:c="2"/>', text: "Before After   "},
  {name: "counted then ordinary", body: 'Before After<text:s text:c="3"/>   ', text: "Before After    "},
  {name: "repeated terminal", body: "Before After   ", text: "Before After "},
  {name: "leading indentation", body: "\n \t Before After   ", text: "Before After "},
  {name: "split terminal", body: "Before After<text:span> </text:span>  ", text: "Before After "},
];
for (const route of ["command", "sync"] as const) {
  for (const sample of records) it(`ODT ${route} preserves ${sample.name} glyphs and full positions`, async () => {
    const pdf = await convert(document(sample.body), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.0001, `${index}: ${glyph.matrix[4]}`);
      assert.ok(Math.abs(page.height - glyph.matrix[5] - 83.25) < 0.0001);
      if (glyph.unicode === " ") assert.ok(Math.abs(glyph.advanceWidth - 3.324) < 0.0001);
    }
  });
  it(`ODT ${route} keeps terminal space styles after Unicode and discarded leading whitespace`, async () => {
    const styles = '<style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt" fo:color="#0000ff"/></style:style>';
    const body = ' \t éBefore<text:span text:style-name="Large">  </text:span>  ';
    const actual = await convert(document(body, styles), route);
    const expected = await convert(document('éBefore<text:span text:style-name="Large"><text:s/></text:span>', styles), route);
    assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs, expected.getPage(0).evaluateDisplayList().glyphs);
  });
  it(`ODT ${route} keeps wrapping and pagination with a normalized terminal space`, async () => {
    const body = Array.from({length: 7}, () => 'Before After Before After ').join('</text:p><text:p text:style-name="P">');
    const counted = body.replaceAll('After </text:p>', 'After<text:s/></text:p>').slice(0, -1) + '<text:s/>';
    const actual = await convert(document(body, "", 240, 250), route);
    const expected = await convert(document(counted, "", 240, 250), route);
    assert.ok(actual.pageCount > 1);
    assert.equal(actual.pageCount, expected.pageCount);
    for (let index = 0; index < actual.pageCount; index++) assert.deepEqual(actual.getPage(index).evaluateDisplayList().glyphs, expected.getPage(index).evaluateDisplayList().glyphs);
  });
}

for (const cancel of [false, true]) it(`retains terminal normalization across storage chunks with cancellation=${cancel}`, async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const source = `<office><office:text><text:p>  éBefore  After ${" ".repeat(32769)}<text:span>  </text:span></text:p></office:text></office>`;
  const xml = await openRetainedXml(toByteSource(source), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage);
  let terminal = false;
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 120 && bytes[90]! & 2) {
      terminal = true;
      if (cancel) controller.abort(new Error("stop terminal space"));
    }
    return write(position, bytes);
  };
  try {
    const operation = retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    if (cancel) await assert.rejects(operation, /stop terminal space/);
    else {
      await operation;
      let text = "";
      for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) text += new TextDecoder().decode(bytes);
      // Internal raw whitespace stays on its existing import path.
      assert.equal(text, "éBefore  After ");
      assert.equal(odtPdfBlocks(encode(source), new Map())[0]!.text, text);
    }
    assert.equal(terminal, true);
  } finally { await xml.close(); await storage.close(); await fs.destroy(); }
});

for (const failure of ["input", "output", "cancel"] as const) it(`keeps terminal-space input and previous PDF atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("Before After   "), previous = encode("previous PDF"), reason = new Error("stop terminal conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({fs, cwd: "/", env: {}, command: "soffice", signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
