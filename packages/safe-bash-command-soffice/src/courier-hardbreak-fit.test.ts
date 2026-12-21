import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import samples from "./fixtures/courier-hardbreak-fit.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(size: number, width: number, text: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="Active" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:margin-right="${504 - width}pt"/></style:style>
      <style:style style:name="Same" style:family="text"><style:text-properties fo:font-family="Courier New" fo:font-size="${size}pt"/></style:style>
      <style:style style:name="Red" style:family="text"><style:text-properties fo:color="#CC0000"/></style:style>
      </office:automatic-styles><office:body><office:text><text:p text:style-name="Active">${text}</text:p><text:p text:style-name="Base">Reset</text:p><text:p text:style-name="Active">${text}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Courier New" fo:font-size="${size}pt" fo:color="#3466A3"/><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="normal" fo:text-align="left"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM glyph lines.
// Keep Alpha is ten characters: the complete portion fits 72/75/84pt, but
// one twip less wraps. Paragraph-end controls also constrain the rounding.
for (const sample of samples)
it(`Courier ${sample.size}pt at ${sample.width}pt before ${sample.hardBreak ? "manual break" : "paragraph end"}`, async () => {
  const display = await convert(document(sample.size, sample.width, `Keep Alpha${sample.hardBreak ? "<text:line-break/>Beta" : ""}`));
  const baselines = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
  assert.deepEqual(baselines.map(y => ({text: display.glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join(""), y: Math.round((792 - y) * 1000) / 1000})), sample.lines);
  assert.equal(display.images.length, 0); assert.equal(display.paths.length, 0);
  for (const y of baselines) for (const [index, glyph] of display.glyphs.filter(g => g.baselineY === y).entries()) {
    assert.equal(glyph.fontSize, sample.size);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationMono");
    assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [52, 102, 163]);
    assert.ok(Math.abs(glyph.matrix[4] - (54.1 + index * sample.size * 0.6)) < 0.002, "PDF paint keeps 600/1000 advances");
  }
});

// Metamorphic controls: equivalent spans and later styles must not hide the
// hard boundary, and every complete portion must fit after earlier breaks.
for (const [name, text, expected] of [
  ["equivalent spans", 'Keep <text:span text:style-name="Same">Alpha<text:line-break/>Beta</text:span>', ["Keep Alpha", "Beta"]],
  ["different following style", 'Keep Alpha<text:line-break/><text:span text:style-name="Red">Beta</text:span>', ["Keep Alpha", "Beta"]],
  ["multiple breaks", 'Keep Alpha<text:line-break/>Keep Alpha<text:line-break/><text:line-break/>Keep Alpha<text:line-break/>Beta', ["Keep Alpha", "Keep Alpha", "Keep Alpha", "Beta"]],
  ["longer portion before break", 'Keep Alpha End<text:line-break/>Beta', ["Keep", "Alpha End", "Beta"]]
] as const)
it(`Courier manual-break fitting preserves ${name}`, async () => {
  const {glyphs} = await convert(document(12, 72, text));
  const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
  assert.deepEqual(baselines.map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("").trimEnd()), [...expected, "Reset", ...expected]);
  const firstLines = baselines.slice(0, expected.length);
  for (const [index, y] of firstLines.entries()) {
    const line = index + (name === "multiple breaks" && index >= 2 ? 1 : 0);
    assert.ok(Math.abs(792 - y - (64 + line * 13.6)) < 0.001);
  }
  if (name === "different following style") for (const glyph of glyphs.filter(g => g.baselineY === baselines[1]))
    assert.deepEqual(Object.values(glyph.color).map(channel => Math.round(channel * 255)), [204, 0, 0]);
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`Courier complete portion before manual breaks keeps output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(12, 72, "Keep Alpha<text:line-break/>Keep Alpha<text:line-break/>Beta");
  const previous = encode("previous PDF"), stopped = new Error("cancelled during publication");
  let published = 0;
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel publication" ? (error: unknown) => error === stopped : /Output byte limit exceeded/);
    if (failure === "cancel publication") assert.ok(published > 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
