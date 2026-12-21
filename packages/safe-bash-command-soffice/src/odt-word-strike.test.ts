import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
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

// Recorded LibreOffice WASM 2.7.2 leaves the space in Abc Def clear.
for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`retains word-only strike through direct, inherited, span and reset styles (${family})`, async () => {
  const decoration = (mode: string) => `style:text-line-through-style="solid" style:text-line-through-type="single" style:text-line-through-mode="${mode}"`;
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" ${decoration("continuous")}/></style:default-style>`;
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const styles = defaults + style("Base", "paragraph", decoration("skip-white-space"));
  const automatic = style("Direct", "paragraph", decoration("skip-white-space")) + style("Child", "paragraph", "", "Base") + style("Span", "text", decoration("skip-white-space")) + style("Reset", "text", decoration("continuous")) + style("Off", "paragraph", decoration("continuous"), "Base");
  const actual = await convert(document(body, styles, automatic));
  const plain = await convert(document(body, styles.replaceAll("skip-white-space", "continuous"), automatic.replaceAll("skip-white-space", "continuous")));
  const appearance = (page: typeof actual) => page.glyphs.map(glyph => ({
    text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color,
    matrix: glyph.matrix.map(value => Math.round(value * 1e9) / 1e9), advance: glyph.advanceWidth
  }));
  assert.deepEqual(appearance(actual), appearance(plain));
  assert.equal(actual.glyphs.filter(g => g.unicode === " ").length, 6);
  for (const [index, space] of actual.glyphs.entries()) {
    const row = Math.floor(index / 7);
    const middle = space.matrix[4] + space.advanceWidth / 2;
    const crossing = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > space.baselineY && start.y < space.baselineY + 6;
    });
    assert.equal(crossing.length, space.unicode === " " && row > 0 && row < 4 ? 0 : 1, `row ${row}`);
  }
});

it("restores word mode around nested resets, adjacent runs, explicit spaces and wrapping", async () => {
  const decoration = (mode: string) => `style:text-line-through-style="solid" style:text-line-through-type="single" style:text-line-through-mode="${mode}"`;
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${decoration("skip-white-space")} style:text-underline-style="solid"/></style:default-style>`;
  const styles = defaults + style("Reset", "text", decoration("continuous")) + style("Words", "text", decoration("skip-white-space"));
  const body = '<text:p>A<text:span>A</text:span><text:s text:c="2"/>B<text:span text:style-name="Reset">C C<text:span text:style-name="Words">D D<text:span>D</text:span></text:span>C C</text:span>B<text:tab/>B&#160;B<text:line-break/>B ' + 'BB BB '.repeat(20) + '</text:p>';
  const actual = await convert(document(body, styles));
  const plain = await convert(document(body, styles.replaceAll("skip-white-space", "continuous")));
  // A stroke flush can change a text matrix at machine epsilon. Compare glyph
  // identity and placement; outlines are determined by that font and matrix.
  const glyphs = (page: typeof actual) => JSON.parse(JSON.stringify(page.glyphs, (key, value: unknown) => key === "outline" ? undefined : typeof value === "number" ? Number(value.toFixed(9)) : value));
  assert.deepEqual(glyphs(actual), glyphs(plain));
  const underlines = (page: typeof actual) => page.paths.filter(path => {
    const start = path.segments[0];
    return start?.kind === "move" && page.glyphs.some(g => start.y < g.baselineY && start.y > g.baselineY - 5);
  });
  // Style boundaries may split identical strokes; compare their painted coverage.
  const coverage = (page: typeof actual) => {
    const result: {left: number; right: number; y: number; width: number}[] = [];
    for (const path of underlines(page)) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const previous = result.at(-1);
      if (previous && previous.y === start.y && previous.width === path.strokeWidth && Math.abs(previous.right - start.x) < 0.051) previous.right = end.x;
      else result.push({left: start.x, right: end.x, y: start.y, width: path.strokeWidth!});
    }
    return result;
  };
  const actualInk = coverage(actual), plainInk = coverage(plain);
  // Preserve the accepted underline edges independently of strike joining.
  // Word-mode boundaries split the physical underline measurement too.
  assert.deepEqual(actualInk.map(line => [line.left, line.right]), [[54, 218.006], [224.1, 253.106], [54.1, 535.35], [54.1, 547.35], [54.1, 257.2]]);
  assert.deepEqual(plainInk.map(line => [line.left, line.right]), [[54, 218.006], [224.1, 253.106], [54.1, 535.3], [54.1, 547.3], [54.1, 257.1]]);
  for (const [index, line] of actualInk.entries()) {
    const control = plainInk[index]!;
    assert.equal(line.y, control.y);
    assert.equal(line.width, control.width);
  }
  for (const [index, glyph] of actual.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 6;
    });
    const continuousSpace = glyph.unicode === " " && actual.glyphs[index - 1]?.unicode === "C";
    assert.equal(strokes.length, glyph.unicode.trim() || continuousSpace ? 1 : 0, `glyph ${index} ${glyph.unicode}`);
  }
});

const decoration = (mode: string) => `style:text-line-through-style="solid" style:text-line-through-type="single" style:text-line-through-mode="${mode}"`;
for (const [name, body] of [
  ["table cells", '<table:table><table:table-column/><table:table-row><table:table-cell><text:p text:style-name="Words">Abc Def</text:p></table:table-cell></table:table-row></table:table>'],
  ["footnotes", '<text:p>Note<text:note text:id="n1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p text:style-name="Words">Abc Def</text:p></text:note-body></text:note></text:p>'],
  ["shaped text", '<text:p text:style-name="Words">אבג דהו</text:p>']
]) it(`skips strike whitespace in ${name}`, async () => {
  const defaults = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:default-style>';
  const actual = await convert(document(body!, defaults + style("Words", "paragraph", decoration("skip-white-space"))));
  const plain = await convert(document(body!, defaults + style("Words", "paragraph", decoration("continuous"))));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  const spaces = actual.glyphs.filter(g => g.unicode === " ");
  assert.ok(spaces.length);
  for (const space of spaces) {
    const middle = space.matrix[4] + space.advanceWidth / 2;
    const crossing = (page: typeof actual) => page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > space.baselineY && start.y < space.baselineY + 6;
    });
    assert.equal(crossing(plain).length, 1);
    assert.equal(crossing(actual).length, 0);
  }
});

it("retains word strike and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", decoration("skip-white-space"))}${style("Reset", "text", decoration("continuous"))}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.strike, part.strikeWords]);
    assert.deepEqual(spans, [[0, 16386, true, true], [16386, 2, true, true], [16388, 1, true, undefined], [16389, 1, true, true]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on word strike ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", decoration("skip-white-space"))), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel strike conversion");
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
