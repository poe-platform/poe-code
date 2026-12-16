import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (color: string) => `style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto" style:text-underline-color="${color}"`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.getPageCount(), 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2: complete solid/single declarations paint
// #D02030 under blue glyphs; explicit font-color returns to the glyph color.
for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`keeps Writer glyphs and underline geometry while resolving color styles (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" ${decoration("font-color")}/></style:default-style>`;
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const styles = defaults + style("Base", "paragraph", decoration("#D02030"));
  const automatic = style("Direct", "paragraph", decoration("#D02030")) + style("Child", "paragraph", "", "Base") + style("Span", "text", decoration("#D02030")) + style("Reset", "text", decoration("font-color")) + style("Off", "paragraph", decoration("font-color"), "Base");
  const actual = await convert(document(body, styles, automatic));
  const plain = await convert(document(body, styles.replaceAll("#D02030", "font-color"), automatic.replaceAll("#D02030", "font-color")));
  assert.deepEqual(actual.glyphs, plain.glyphs, "color must not move or repaint glyphs");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(6));
  assert.equal(actual.paths.length, 6);
  for (const [row, path] of actual.paths.entries()) {
    const expected = row > 0 && row < 4 ? {r: 208 / 255, g: 32 / 255, b: 48 / 255} : {r: 52 / 255, g: 102 / 255, b: 163 / 255};
    for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(path.strokeColor![channel] - expected[channel]) < 0.00001);
    assert.deepEqual({...path, strokeColor: undefined}, {...plain.paths[row], strokeColor: undefined});
  }
});

it("restores underline color across nested spans, counted spaces, tabs and line wrapping", async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" ${decoration("font-color")} style:text-line-through-style="solid"/></style:default-style>`;
  const styles = defaults + style("Red", "text", decoration("#D02030")) + style("Child", "text", "", "Red") + style("Reset", "text", decoration("font-color"));
  const body = '<text:p>A<text:span text:style-name="Red">B<text:s text:c="2"/>B<text:tab/>B<text:span text:style-name="Reset">C<text:span text:style-name="Child">D<text:span>D</text:span></text:span>C</text:span>B<text:line-break/>B</text:span>A ' + '<text:span text:style-name="Red">BBBB BBBB BBBB BBBB BBBB BBBB BBBB BBBB BBBB BBBB</text:span> A</text:p><text:p>A</text:p>';
  const actual = await convert(document(body, styles));
  const plain = await convert(document(body, styles.replaceAll("#D02030", "font-color")));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2);
  const strikes = (page: typeof actual) => page.paths.filter(path => {
    const start = path.segments[0];
    return start?.kind === "move" && page.glyphs.some(glyph => start.y > glyph.baselineY && start.y < glyph.baselineY + 6);
  });
  assert.deepEqual(strikes(actual), strikes(plain), "strike decoration must not change");
  for (const glyph of actual.glyphs.filter(g => "ABCD".includes(g.unicode))) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
    });
    assert.equal(strokes.length, 1, glyph.unicode);
    const control = plain.paths.find(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
    });
    assert.ok(control);
    assert.equal(strokes[0]!.strokeWidth, control.strokeWidth);
    assert.equal(strokes[0]!.segments[0]!.kind === "move" && strokes[0]!.segments[0]!.y, control.segments[0]!.kind === "move" && control.segments[0]!.y);
    const expected = "BD".includes(glyph.unicode) ? [208, 32, 48] : [52, 102, 163];
    const paint = strokes[0]!.strokeColor!;
    [paint.r, paint.g, paint.b].forEach((channel, i) => assert.ok(Math.abs(channel - expected[i]! / 255) < 0.00001));
  }
});

it("retains underline colors and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Red", "paragraph", decoration("#D02030"))}${style("Reset", "text", decoration("font-color"))}</styles><text:p text:style-name="Red">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.underlineColor]);
    assert.deepEqual(spans, [[0, 16386, "d02030"], [16386, 2, "d02030"], [16388, 1, undefined], [16389, 1, "d02030"]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on underline color ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Red">Abc Def</text:p>', style("Red", "paragraph", decoration("#D02030"))), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel underline conversion");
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
