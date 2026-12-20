import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, styles = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style>${styles}</office:automatic-styles><office:body><office:text>\n  <text:p text:style-name="P">${body}</text:p>\n</office:text></office:body></office:document-content>`),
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

// Recorded Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0 controls:
// literal CR, CRLF and numeric CR yield Before After at Y=83.25pt,
// with After at X=110.751991pt. Explicit controls retain their own layout.
// Repeated/mixed/styled cases are derived controls, not fresh WASM samples.
for (const sample of [
  {name: "literal CR", body: "Before\rAfter"},
  {name: "literal CRLF", body: "Before\r\nAfter"},
  {name: "numeric CR", body: "Before&#13;After"},
  {name: "repeated CR", body: "Before\r\r&#13;After"},
  {name: "mixed whitespace", body: "Before \r\n\t&#13; &#10;&#9;After"},
  {name: "CR across spans", body: "Before\r<text:span>\n&#13;\t</text:span>\rAfter"},
  {name: "leading and trailing CR", body: "\r\n Before\rAfter\r\r", terminal: 1},
  {name: "CR around counted spaces", body: 'Before\r<text:s text:c="2"/>&#13;After', spaces: 4},
  {name: "explicit tab", body: "Before<text:tab/>After", spaces: 0, afterX: 128.8},
  {name: "explicit break", body: "Before<text:line-break/>After", spaces: 0, afterX: 72.1, afterY: 97.05},
]) it(`retained ODT folds ${sample.name} with recorded whitespace geometry`, async () => {
  const pdf = await convert(document(sample.body), "command"), page = pdf.getPage(0);
  const glyphs = page.evaluateDisplayList().glyphs, spaces = sample.spaces ?? 1;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before" + " ".repeat(spaces) + "After" + " ".repeat(sample.terminal ?? 0));
  const before = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756];
  const afterX = sample.afterX ?? 107.428 + spaces * 3.324;
  const origins = [...before, ...Array.from({length: spaces}, (_, i) => 107.428 + i * 3.324),
    ...[0, 7.992, 11.316, 14.64, 21.312].map(x => afterX + x),
    ...Array.from({length: sample.terminal ?? 0}, (_, i) => afterX + 25.308 + i * 3.324)];
  for (const [i, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - origins[i]!) < 0.0001, `${i}: ${glyph.matrix[4]}`);
    assert.ok(Math.abs(page.height - glyph.matrix[5] - (i >= 6 + spaces ? sample.afterY ?? 83.25 : 83.25)) < 0.0001);
  }
});

it("retained ODT keeps nested styles, UTF-8 offsets and explicit controls beside CR", async () => {
  const styles = '<style:style style:name="Blue" style:family="text"><style:text-properties fo:font-size="24pt" fo:color="#0000ff"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>';
  const actual = await convert(document('\r éBefore\r\n <text:span text:style-name="Blue">&#13;After<text:span text:style-name="Bold"> \r\tBold</text:span>\r End</text:span>\r<text:tab/>\rfin<text:line-break/>\rLast', styles), "command");
  const expected = await convert(document('éBefore <text:span text:style-name="Blue">After<text:span text:style-name="Bold"> Bold</text:span> End</text:span> <text:tab/> fin<text:line-break/> Last', styles), "command");
  assert.deepEqual(actual.getPage(0).evaluateDisplayList().glyphs, expected.getPage(0).evaluateDisplayList().glyphs);
});

it("sync ODT keeps the passing CR, CRLF and numeric-CR controls", async () => {
  for (const body of ["Before\rAfter", "Before\r\nAfter", "Before&#13;After"]) {
    const pdf = await convert(document(body), "sync"), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before After");
    assert.ok(Math.abs(glyphs.find(g => g.unicode === "A")!.matrix[4] - 110.751991) < 0.0001);
    assert.ok(glyphs.every(g => Math.abs(page.height - g.matrix[5] - 83.25) < 0.0001));
  }
});

for (const failure of ["input", "output", "cancel"] as const)
it(`ODT raw CR preserves source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("Before \r\n&#13; After"), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel CR conversion");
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
