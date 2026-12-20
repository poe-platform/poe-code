import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (width: string) => `style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="${width}"`;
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

// Recorded LibreOffice WASM 2.7.2 at 18pt: bold line widths and baseline offsets.
for (const [family, thinWidth, thinOffset, boldWidth, boldOffset] of [
  ["Arial", 1, 15.2, 1.9, 15.3], ["Times New Roman", 1, 15, 2, 15], ["Courier New", 1.3, 13.8, 2.5, 13.8]
] as const)
it(`retains bold overline width without changing glyphs (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" ${decoration("auto")}/></style:default-style>`;
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const styles = defaults + style("Base", "paragraph", decoration("bold"));
  const automatic = style("Direct", "paragraph", decoration("bold")) + style("Child", "paragraph", "", "Base") + style("Span", "text", decoration("bold")) + style("Reset", "text", decoration("auto")) + style("Off", "paragraph", decoration("auto"), "Base");
  const actual = await convert(document(body, styles, automatic));
  const plain = await convert(document(body, styles.replaceAll('width="bold"', 'width="auto"'), automatic.replaceAll('width="bold"', 'width="auto"')));
  assert.deepEqual(actual.glyphs, plain.glyphs, "bold overline must not move, recolor or embolden glyphs");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(6));
  for (const [index, glyph] of actual.glyphs.entries()) {
    const heavy = index >= 7 && index < 28;
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && Math.abs(start.y - glyph.baselineY - (heavy ? boldOffset : thinOffset)) < 0.01;
    });
    assert.equal(strokes.length, 1, `glyph ${index} ${glyph.unicode}`);
    assert.equal(strokes[0]!.strokeWidth, heavy ? boldWidth : thinWidth);
    assert.deepEqual(strokes[0]!.strokeColor, glyph.color);
    assert.deepEqual(strokes[0]!.dashArray ?? [], []);
  }
});

it("restores default bold overlines after nested resets and preserves shaped text", async () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${decoration("bold")}/></style:default-style>` +
    style("Thin", "text", decoration("auto")) + style("Absent", "text") + style("Off", "text", 'style:text-overline-style="none"') + style("Heavy", "text", decoration("bold"));
  const body = '<text:p>A<text:span text:style-name="Thin">B<text:span text:style-name="Absent">B</text:span><text:span text:style-name="Heavy">A</text:span>B</text:span>A<text:s text:c="2"/><text:span text:style-name="Off">C</text:span>A<text:line-break/>Á</text:p>';
  const actual = await convert(document(body, styles));
  const plain = await convert(document(body, styles.replaceAll('width="bold"', 'width="auto"')));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  for (const glyph of actual.glyphs.filter(g => "ABC ".includes(g.unicode))) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && start.y > glyph.baselineY + 14 && start.y < glyph.baselineY + 16;
    });
    assert.equal(strokes.length, glyph.unicode === "C" ? 0 : 1, glyph.unicode);
    if (strokes.length) assert.equal(strokes[0]!.strokeWidth, glyph.unicode === "B" ? 1 : 1.9);
  }
});

it("retains bold overline width and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:text-overline-style="solid" style:text-overline-width="bold"')}${style("Reset", "text", 'style:text-overline-style="none"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.overline]);
    assert.deepEqual(spans, [[0, 16386, "bold"], [16386, 2, "bold"], [16388, 1, false], [16389, 1, "bold"]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
