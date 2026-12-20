import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (type: string) => `style:text-overline-style="solid" style:text-overline-type="${type}" style:text-overline-width="auto"`;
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

// Recorded LibreOffice WASM 2.7.2 at 18pt: double line widths and baseline offsets.
for (const [family, thinWidth, thinOffset, doubleWidth, offsets] of [
  ["Arial", 1, 15.2, 0.6, [15.8, 14]], ["Times New Roman", 1, 15, 0.6, [15.6, 13.8]], ["Courier New", 1.3, 13.8, 0.8, [14.6, 12.2]]
] as const)
it(`retains double overline width without changing glyphs (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p><text:p text:style-name="Single">Abc Def</text:p><text:p text:style-name="OverSingle">Abc Def</text:p><text:p text:style-name="SingleReset">Abc Def</text:p>';
  const styles = defaults + style("Base", "paragraph", decoration("double")) + style("Single", "paragraph", decoration("single"));
  const off = 'style:text-overline-style="none" style:text-overline-type="none"';
  const automatic = style("Direct", "paragraph", decoration("double")) + style("Child", "paragraph", "", "Base") + style("Span", "text", decoration("double")) + style("Reset", "text", off) + style("Off", "paragraph", off, "Base") + style("OverSingle", "paragraph", decoration("double"), "Single") + style("SingleReset", "paragraph", decoration("single"), "Base");
  const actual = await convert(document(body, styles, automatic));
  const plain = await convert(document(body, styles.replaceAll('type="double"', 'type="single"'), automatic.replaceAll('type="double"', 'type="single"')));
  assert.deepEqual(actual.glyphs, plain.glyphs, "double overline must not move, recolor or change glyphs");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(9));
  for (const [index, glyph] of actual.glyphs.entries()) {
    const row = Math.floor(index / 7), double = [1, 2, 3, 7].includes(row);
    const count = double ? 2 : [6, 8].includes(row) ? 1 : 0;
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && (double ? offsets : [thinOffset]).some(offset => Math.abs(start.y - glyph.baselineY - offset) < 0.01);
    });
    assert.equal(strokes.length, count, `glyph ${index} ${glyph.unicode}`);
    for (const stroke of strokes) {
      assert.equal(stroke.strokeWidth, double ? doubleWidth : thinWidth);
      assert.deepEqual(stroke.strokeColor, glyph.color);
      assert.deepEqual(stroke.dashArray ?? [], []);
    }
  }
});

it("restores default double overlines after nested resets and preserves shaped text", async () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${decoration("double")}/></style:default-style>` +
    style("Thin", "text", decoration("single")) + style("Absent", "text") + style("Off", "text", 'style:text-overline-style="none" style:text-overline-type="none"') + style("Heavy", "text", decoration("double"));
  const body = '<text:p>A<text:span text:style-name="Thin">B<text:span text:style-name="Absent">B</text:span><text:span text:style-name="Heavy">A</text:span>B</text:span>A<text:s text:c="2"/><text:span text:style-name="Off">C</text:span>A<text:line-break/>Á</text:p>';
  const actual = await convert(document(body, styles));
  const plain = await convert(document(body, styles.replaceAll('type="double"', 'type="single"')));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && start.y >= glyph.baselineY + 13.99 && start.y < glyph.baselineY + 16;
    });
    assert.equal(strokes.length, glyph.unicode === "C" ? 0 : glyph.unicode === "B" ? 1 : 2, glyph.unicode);
    if (strokes.length) assert.equal(strokes[0]!.strokeWidth, glyph.unicode === "B" ? 1 : 0.6);
  }
});

it("retains double overline width and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:text-overline-style="solid" style:text-overline-type="double"')}${style("Reset", "text", 'style:text-overline-style="none"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.overline]);
    assert.deepEqual(spans, [[0, 16386, "double"], [16386, 2, "double"], [16388, 1, false], [16389, 1, "double"]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on double overline ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", 'style:text-overline-style="solid" style:text-overline-type="double"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel overline conversion");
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
