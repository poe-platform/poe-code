import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, styles = "", paragraphProperties = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt">${paragraphProperties}</style:paragraph-properties><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style>${styles}</office:automatic-styles><office:body><office:text>\n  <text:p text:style-name="P">${body}</text:p>\n</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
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

// Recorded actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0:
// raw TAB yields Before After on the 83.25pt baseline; After starts at
// 110.751991pt. Explicit text:tab starts After at 128.800003pt instead.
// Mixed/counting/style cases below are derived controls, not fresh WASM samples.
const before = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756];
const after = [0, 7.992, 11.316, 14.64, 21.312];
for (const sample of [
  {name: "raw TAB", body: "Before\tAfter", spaces: 1},
  {name: "repeated TAB", body: "Before\t\tAfter", spaces: 1},
  {name: "TAB adjacent to ordinary spaces and LF", body: "Before \t\n \t After", spaces: 1},
  {name: "TAB across spans", body: "Before\t<text:span> \n\t</text:span>\tAfter", spaces: 1},
  {name: "TAB around counted spaces", body: 'Before\t\t<text:s text:c="2"/>\t\n After', spaces: 4},
  {name: "leading and terminal TAB", body: "\t \nBefore\tAfter\t\t \n", spaces: 1, terminal: 1},
  {name: "terminal counted spaces beside TAB", body: 'Before\tAfter\t<text:s text:c="2"/>\t\t', spaces: 1, terminal: 4},
  {name: "explicit tab", body: "Before<text:tab/>After", spaces: 0, afterX: 128.8},
  {name: "raw TAB beside an explicit tab", body: "Before\t<text:tab/>After", spaces: 1, afterX: 128.8},
  {name: "authored tab stop", body: "Before\t<text:tab/>After", spaces: 1, afterX: 162.1,
    properties: '<style:tab-stops><style:tab-stop style:position="90pt"/></style:tab-stops>'},
]) it(`retained ODT imports ${sample.name} without changing glyph geometry`, async () => {
  const pdf = await convert(document(sample.body, "", sample.properties), "command"), page = pdf.getPage(0);
  const glyphs = page.evaluateDisplayList().glyphs, afterX = sample.afterX ?? 107.428 + sample.spaces * 3.324;
  assert.equal(pdf.pageCount, 1); assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before" + " ".repeat(sample.spaces) + "After" + " ".repeat(sample.terminal ?? 0));
  const origins = [...before, ...Array.from({length: sample.spaces}, (_, i) => 107.428 + i * 3.324),
    ...after.map(x => afterX + x), ...Array.from({length: sample.terminal ?? 0}, (_, i) => afterX + 25.308 + i * 3.324)];
  for (const [i, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - origins[i]!) < 0.0001, `${i}: ${glyph.matrix[4]}`);
    assert.ok(Math.abs(page.height - glyph.matrix[5] - 83.25) < 0.0001);
    if (glyph.unicode === " ") assert.ok(Math.abs(glyph.advanceWidth - 3.324) < 0.0001);
  }
});

it("retained ODT keeps nested formatting and UTF-8 offsets after collapsing TAB", async () => {
  const styles = '<style:style style:name="Blue" style:family="text"><style:text-properties fo:font-size="24pt" fo:color="#0000ff"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>';
  const actual = await convert(document('\t éBefore\t <text:span text:style-name="Blue">\n\tAfter<text:span text:style-name="Bold"> \t\tBold</text:span>\t End</text:span>\t fin\t ', styles), "command");
  const expected = await convert(document('éBefore <text:span text:style-name="Blue">After<text:span text:style-name="Bold"> Bold</text:span> End</text:span> fin ', styles), "command");
  assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs, expected.getPage(0).evaluateDisplayList().glyphs);
});

it("sync ODT retains the passing raw-TAB whitespace control and explicit-tab layout", async () => {
  for (const [body, text, afterX] of [["Before\tAfter", "Before After", 110.752], ["Before<text:tab/>After", "BeforeAfter", 128.8]] as const) {
    const pdf = await convert(document(body), "sync"), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), text);
    assert.ok(Math.abs(glyphs.find(g => g.unicode === "A")!.matrix[4] - afterX) < 0.0001);
    assert.ok(glyphs.every(g => Math.abs(page.height - g.matrix[5] - 83.25) < 0.0001));
  }
});

for (const failure of ["input", "output", "cancel"] as const)
it(`ODT raw TAB preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("Before \t\n\t After"), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel TAB conversion");
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
