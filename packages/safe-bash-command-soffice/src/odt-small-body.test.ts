import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(height: number, lines: string[], size = 12, spacing = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:text-align="left" ${spacing}/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="${size}pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text>${lines.map(text => `<text:p text:style-name="P1"><text:span text:style-name="T1">${text}</text:span></text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles/><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${height}pt" fo:margin-top="72pt" fo:margin-bottom="72pt" fo:margin-left="72pt" fo:margin-right="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  });
}
const args = ["--convert-to", "pdf", "/input.odt"];
async function convert(input: Uint8Array, route: "command" | "sync", error = "") {
  const original = input.slice(), saved = encode("previous PDF");
  if (route === "sync") {
    const files = new Map([["/input.odt", input], ["/input.pdf", saved]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, error ? 1 : 0, result.stderr);
    assert.ok(result.stderr.includes(error), result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    if (error) assert.deepEqual(files.get("/input.pdf"), saved);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", saved);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    assert.ok(stderr.includes(error), stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (error) assert.deepEqual(output, saved);
    return output;
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual} != ${expected}`);

// Recorded actual @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 WASM.
// These four documents have separate Arial 12pt paragraphs and no stories.
// WASM rounds the 181pt MediaBox to 180.992125984252pt; keep our authored
// 181pt geometry and the unchanged glyph coordinates. Both control rasters
// (181/216pt) matched at 144/288/576 DPI. No reference renderer runs here.
const origins = [[72.1, 80.092, 86.764, 90.088, 96.76, 100.756], [72.1, 80.092, 83.416, 86.74, 93.412]];
for (const route of ["command", "sync"] as const) {
  for (const [height, count] of [[180, 1], [180, 2], [181, 2], [216, 2]] as const)
  it(`ODT ${route} fits ${count} recorded lines on a ${height}pt page`, async () => {
    const pdf = PdfDocument.load(await convert(document(height, ["Before", "After"].slice(0, count)), route));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, height);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), count === 1 ? "Before" : "BeforeAfter");
    for (const [index, glyph] of glyphs.entries()) {
      const line = index < 6 ? 0 : 1;
      near(glyph.matrix[4], origins[line]![index - (line ? 6 : 0)]!);
      near(page.height - glyph.baselineY, line ? 97.05 : 83.25);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  });

  // Geometry controls, not additional oracle records: each measured font box
  // fits its physical rectangle, including one smaller than the 11pt cursor inset.
  for (const [body, size] of [[10, 8], [14, 12], [18, 12], [30, 24]] as const)
  it(`ODT ${route} admits a ${size}pt font in a ${body}pt body`, async () => {
    const pdf = PdfDocument.load(await convert(document(144 + body, ["Before"], size), route));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before");
    for (const glyph of glyphs) {
      assert.equal(glyph.fontSize, size);
      assert.ok(glyph.baselineY > 72 && glyph.baselineY < page.height - 72);
    }
  });

  for (const joined of [false, true]) it(`ODT ${route} makes forward progress through overflowing ${joined ? "lines" : "paragraphs"}`, async () => {
    const lines = ["Before", "After", "Third", "Fourth", "Fifth"];
    const pdf = PdfDocument.load(await convert(document(180, joined ? [lines.join("<text:line-break/>")] : lines), route));
    assert.equal(pdf.pageCount, 3);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), lines.slice(index * 2, index * 2 + 2).join(""));
      const baselines = [...new Set(glyphs.map(glyph => page.height - glyph.baselineY))];
      baselines.forEach((baseline, line) => near(baseline, 83.25 + line * 13.8));
    }
  });

  for (const [height, size, error] of [
    [144, 12, "no usable body area"], [145, 12, "taller than the text column"],
    [180, 48, "taller than the text column"]
  ] as const) it(`ODT ${route} rejects impossible ${height}pt/${size}pt layout atomically`, async () => {
    await convert(document(height, ["Before"], size), route, error);
  });
}

it("retained ODT measures exact line spacing against the physical body height", async () => {
  const pdf = PdfDocument.load(await convert(document(180, ["Before"], 12, 'fo:line-height="30pt"'), "command"));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  for (const glyph of page.evaluateDisplayList().glyphs) near(page.height - glyph.baselineY, 96);
  await convert(document(180, ["Before"], 12, 'fo:line-height="40pt"'), "command", "taller than the text column");
});

for (const failure of ["output", "cancel"] as const) it(`small-body overflow preserves output and releases bounded storage on ${failure}`, async () => {
  const input = document(180, ["Before", "After", "Third"]), saved = encode("previous PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel small-body conversion");
  const handles = new Set<unknown>();
  let reads = 0;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); reads++; return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel") controller.abort(reason);
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, "/input.pdf", saved);
    const command = createSofficeCommand(failure === "output" ? {limits: {maxOutputBytes: 100}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof RangeError);
    assert.ok(reads > 0); assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await backing.destroy();}
});
