import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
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

// Compact recorded Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0 controls:
// lexical LF and ordinary space have identical glyphs; the authored break
// starts After at (72.1, 97.05). No native or live reference renderer is used.
const before = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756];
const after = [0, 7.992, 11.316, 14.64, 21.312];
for (const route of ["command", "sync"] as const) {
  for (const sample of [
    {name: "raw LF", body: "Before\nAfter", spaces: 1, hardBreak: false},
    {name: "ordinary space", body: "Before After", spaces: 1, hardBreak: false},
    {name: "explicit break", body: "Before<text:line-break/>After", spaces: 0, hardBreak: true},
    // Derived normalization controls, not additional recorded WASM samples.
    {name: "repeated LF and adjacent spaces", body: "Before \n\n  \n After", spaces: 1, hardBreak: false},
    {name: "LF before counted spaces", body: 'Before\n<text:s text:c="2"/>After', spaces: 3, hardBreak: false},
  ]) it(`ODT ${route} imports ${sample.name} with the expected glyph positions`, async () => {
    const pdf = await convert(document(sample.body), route), page = pdf.getPage(0);
    const glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1); assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before" + " ".repeat(sample.spaces) + "After");
    const origins = [...before, ...Array.from({length: sample.spaces}, (_, i) => 107.428 + i * 3.324),
      ...after.map(x => x + (sample.hardBreak ? 72.1 : 107.428 + sample.spaces * 3.324))];
    for (const [i, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.equal(glyph.fontSize, 12); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - origins[i]!) < 0.0001, `${i}: ${glyph.matrix[4]}`);
      assert.ok(Math.abs(page.height - glyph.matrix[5] - (sample.hardBreak && i >= 6 ? 97.05 : 83.25)) < 0.0001);
      if (glyph.unicode === " ") assert.ok(Math.abs(glyph.advanceWidth - 3.324) < 0.0001);
    }
  });

  it(`ODT ${route} preserves effective styles across LF, nested spans and UTF-8 text`, async () => {
    const styles = '<style:style style:name="Blue" style:family="text"><style:text-properties fo:font-size="24pt" fo:color="#0000ff"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>';
    const actual = await convert(document('\n  éBefore\n <text:span text:style-name="Blue">\n After<text:span text:style-name="Bold"> \n\n Bold</text:span>\n End</text:span>\n fin\n ', styles), route);
    const expected = await convert(document('éBefore <text:span text:style-name="Blue">After<text:span text:style-name="Bold"> Bold</text:span> End</text:span> fin ', styles), route);
    assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs, expected.getPage(0).evaluateDisplayList().glyphs);
  });

  it(`ODT ${route} preserves wrapping and pagination after lexical LF normalization`, async () => {
    const body = Array.from({length: 7}, () => "Before\n After\n Before\n After ").join('</text:p><text:p text:style-name="P">');
    const actual = await convert(document(body, "", 240, 250), route);
    const expected = await convert(document(body.replaceAll("\n ", " "), "", 240, 250), route);
    assert.ok(actual.pageCount > 1); assert.equal(actual.pageCount, expected.pageCount);
    for (let i = 0; i < actual.pageCount; i++) assert.deepEqual(actual.getPage(i).evaluateDisplayList().glyphs, expected.getPage(i).evaluateDisplayList().glyphs);
  });

  it(`ODT ${route} keeps authored breaks between LF-normalized text runs`, async () => {
    const body = 'Before\n After<text:line-break/><text:line-break/><text:span>Next\n Last</text:span>';
    const actual = await convert(document(body), route);
    const expected = await convert(document('Before After<text:line-break/><text:line-break/><text:span>Next Last</text:span>'), route);
    assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs, expected.getPage(0).evaluateDisplayList().glyphs);
  });
}

for (const failure of ["input", "output", "cancel"] as const)
it(`ODT raw LF preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("Before \n\n After"), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel LF conversion");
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
