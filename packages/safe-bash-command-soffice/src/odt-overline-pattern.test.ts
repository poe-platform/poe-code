import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

// Coalescing PDF paths changes floating-point accumulation below 1e-9pt.
function assertGlyphs(actual: unknown, expected: unknown) {
  const numbers: number[][] = [[], []];
  const structures = [actual, expected].map((glyphs, index) => JSON.stringify(glyphs, (_key, value: unknown) => {
    if (typeof value !== "number") return value;
    numbers[index]!.push(value);
    return 0;
  }));
  assert.equal(structures[0], structures[1], "decoration must preserve every glyph property");
  assert.equal(numbers[0]!.length, numbers[1]!.length);
  numbers[0]!.forEach((value, index) => assert.ok(Math.abs(value - numbers[1]![index]!) < 1e-9, `glyph coordinate ${index}: ${value} != ${numbers[1]![index]}`));
}
const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (pattern: string) => `style:text-overline-style="${pattern}" style:text-overline-type="${pattern === "none" ? "none" : "single"}" style:text-overline-width="auto"`;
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

// Recorded LibreOffice WASM 2.7.2: 18pt strokes, baseline offsets and PDF dash patterns.
for (const pattern of ["dotted", "dash", "long-dash", "dot-dash", "dot-dot-dash"] as const) {
for (const [family, width, offset] of [["Arial", 1, 15.2], ["Times New Roman", 1, 15], ["Courier New", 1.3, 13.8]] as const)
it(`retains ${pattern} overlines through direct and inherited styles (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" ${decoration("solid")}/></style:default-style>`;
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const styles = defaults + style("Base", "paragraph", decoration(pattern));
  const automatic = style("Direct", "paragraph", decoration(pattern)) + style("Child", "paragraph", "", "Base") + style("Span", "text", decoration(pattern)) + style("Reset", "text", decoration("solid")) + style("Off", "paragraph", 'style:text-overline-style="none" style:text-overline-type="none" style:text-overline-width="auto"', "Base");
  const actual = await convert(document(body, styles, automatic));
  const plain = await convert(document(body, styles.replaceAll(`style="${pattern}"`, 'style="solid"'), automatic.replaceAll(`style="${pattern}"`, 'style="solid"')));
  assertGlyphs(actual.glyphs, plain.glyphs);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(6));
  if (pattern !== "dotted") assert.equal(actual.paths.filter(path => path.dashArray?.length).length, 3, "dash phase continues across words and spaces");
  for (const [index, glyph] of actual.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && Math.abs(start.y - glyph.baselineY - offset) < 0.01;
    });
    assert.equal(strokes.length, index >= 35 ? 0 : 1, `glyph ${index} ${glyph.unicode}`);
    if (!strokes.length) continue;
    assert.equal(strokes[0]!.strokeWidth, width);
    assert.deepEqual(strokes[0]!.strokeColor, glyph.color);
    assert.deepEqual(strokes[0]!.dashArray ?? [], index >= 7 && index < 28 ? pattern === "dotted" ? [width] : pattern === "dot-dot-dash" ? [4 * width, 2 * width, width, 2 * width, width, 2 * width] : pattern === "dot-dash" ? [4 * width, 2 * width, width, 2 * width] : [pattern === "long-dash" ? 8 * width : 4 * width, 2 * width] : []);
    assert.equal(strokes[0]!.dashPhase ?? 0, 0);
  }
});

it(`restores default ${pattern} overlines after nested absent, solid and off spans`, async () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${decoration(pattern)}/></style:default-style>` +
    style("Solid", "text", decoration("solid")) + style("Absent", "text") + style("Off", "text", 'style:text-overline-style="none" style:text-overline-type="none" style:text-overline-width="auto"') + style("Dots", "text", decoration(pattern));
  const body = '<text:p>A<text:span text:style-name="Solid">B<text:span text:style-name="Absent">B</text:span><text:span text:style-name="Dots">A</text:span>B</text:span>A<text:s text:c="2"/><text:span text:style-name="Off">C</text:span>A<text:line-break/>Á</text:p>';
  const actual = await convert(document(body, styles));
  const plain = await convert(document(body, styles.replaceAll(`style="${pattern}"`, 'style="solid"')));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  for (const glyph of actual.glyphs.filter(g => "ABC ".includes(g.unicode))) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && Math.abs(start.y - glyph.baselineY - 15.2) < 0.01;
    });
    assert.equal(strokes.length, glyph.unicode === "C" ? 0 : 1, glyph.unicode);
    if (strokes.length) assert.deepEqual(strokes[0]!.dashArray ?? [], glyph.unicode === "B" ? [] : pattern === "dotted" ? [1] : pattern === "dot-dot-dash" ? [4, 2, 1, 2, 1, 2] : pattern === "dot-dash" ? [4, 2, 1, 2] : [pattern === "long-dash" ? 8 : 4, 2], `${glyph.unicode} at ${glyph.matrix[4]} baseline ${glyph.baselineY}`);
  }
});

it(`confines ${pattern} overlines to the selected span and preserves neighboring text`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' +
    style("Pattern", "text", decoration(pattern)) + style("Off", "text", 'style:text-overline-style="none" style:text-overline-type="none" style:text-overline-width="auto"');
  const target = '<text:span text:style-name="Pattern">Abc Def</text:span>';
  const body = `<text:p>Before${target}After</text:p>`;
  const actual = await convert(document(body, styles));
  const reset = await convert(document(body.replace("Abc Def", '<text:span text:style-name="Off">Abc Def</text:span>'), styles));
  const plain = await convert(document(body, styles.replaceAll(`style="${pattern}"`, 'style="none"').replaceAll('type="single"', 'type="none"')));
  assert.deepEqual(reset.paths, []);
  assert.deepEqual(plain.paths, []);
  assertGlyphs(actual.glyphs, reset.glyphs);
  assertGlyphs(actual.glyphs, plain.glyphs);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAbc DefAfter");
  // Body glyph origins include a 0.1pt text-only offset from decoration origins.
  const left = actual.glyphs[6]!.matrix[4] - 0.1;
  // Native Writer ends the decoration at the layout edge before After,
  // beyond the last glyph's quantized PDF advance.
  const right = actual.glyphs[13]!.matrix[4] - 0.1;
  assert.ok(actual.paths.length > 0);
  for (const path of actual.paths) {
    assert.deepEqual(path.dashArray, pattern === "dotted" ? [1] : pattern === "dot-dot-dash" ? [4, 2, 1, 2, 1, 2] : pattern === "dot-dash" ? [4, 2, 1, 2] : [pattern === "long-dash" ? 8 : 4, 2]);
    for (const segment of path.segments) {
      assert.ok(segment.kind === "move" || segment.kind === "line");
      assert.ok(segment.x >= left - 0.01 && segment.x <= right + 0.01, `${segment.x} outside ${left}..${right}`);
    }
  }
});

it(`retains ${pattern} overlines and UTF-8 offsets across bounded storage chunks`, async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", decoration(pattern))}${style("Reset", "text", 'style:text-overline-style="none" style:text-overline-type="none"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.overline]);
    assert.deepEqual(spans, [[0, 16386, pattern], [16386, 2, pattern], [16388, 1, false], [16389, 1, pattern]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on ${pattern} overline ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", decoration(pattern))), previous = encode("previous PDF");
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
}
