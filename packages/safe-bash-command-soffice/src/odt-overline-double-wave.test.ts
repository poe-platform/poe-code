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

function sameGlyphs(actual: Awaited<ReturnType<typeof convert>>, plain: Awaited<ReturnType<typeof convert>>) {
  assert.equal(actual.glyphs.length, plain.glyphs.length);
  for (const [index, glyph] of actual.glyphs.entries()) {
    const control = plain.glyphs[index]!;
    assert.equal(glyph.unicode, control.unicode);
    assert.equal(glyph.fontName, control.fontName);
    assert.equal(glyph.fontSize, control.fontSize);
    assert.deepEqual(glyph.color, control.color);
    for (const [axis, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - control.matrix[axis]!) < 1e-8);
    assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 1e-8);
  }
}

// Recorded LibreOffice WASM 2.7.2: wave center and control-point amplitude at 18pt.
for (const [family, offset, amplitude, separation, curves] of [["Arial", 14.9, 1.2, 0.75, 27], ["Times New Roman", 14.7, 1.3, 0.75, 24], ["Courier New", 13.4, 1.8, 0.95, 21]] as const)
it(`retains direct, inherited and reset double-wave overlines (${family})`, async () => {
  const wave = 'style:text-overline-style="wave" style:text-overline-type="double" style:text-overline-width="auto"';
  const off = 'style:text-overline-style="none" style:text-overline-type="none"';
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const styles = defaults + style("Base", "paragraph", wave) + style("Solid", "paragraph", decoration("auto"));
  const automatic = style("Direct", "paragraph", wave) + style("Child", "paragraph", "", "Base") + style("Span", "text", wave) + style("Reset", "text", off) + style("Off", "paragraph", off, "Base") + style("OverSolid", "paragraph", wave, "Solid") + style("SolidReset", "paragraph", decoration("auto"), "Base");
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p><text:p text:style-name="Solid">Abc Def</text:p><text:p text:style-name="OverSolid">Abc Def</text:p><text:p text:style-name="SolidReset">Abc Def</text:p>';
  const actual = await convert(document(body, styles, automatic));
  const plain = await convert(document(body, styles.replaceAll(wave, off), automatic.replaceAll(wave, off)));
  sameGlyphs(actual, plain);
  const waves = actual.paths.filter(path => path.segments[1]?.kind === "cubic");
  assert.equal(waves.length, 8);
  assert.equal(actual.paths.filter(path => path.segments[1]?.kind === "line").length, 6);
  for (const [pathIndex, row] of [1, 2, 3, 7].entries()) {
    for (const line of [0, 1]) {
      const path = waves[pathIndex * 2 + line]!, glyph = actual.glyphs[row * 7]!;
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      assert.ok(Math.abs(start.y - glyph.baselineY - offset + line * separation) < 0.01);
      assert.deepEqual(path.strokeColor, glyph.color);
      assert.equal(path.strokeWidth, 0.05);
      assert.equal(path.segments.length, curves + 1);
      for (const [index, segment] of path.segments.slice(1).entries()) {
        assert.ok(segment.kind === "cubic");
        assert.ok(Math.abs(segment.y - start.y) < 0.0001);
        assert.ok(Math.abs(segment.y2 - start.y - (index % 2 ? -amplitude : amplitude)) < 0.0001);
        assert.ok(Math.abs(segment.x - start.x - (index + 1) * amplitude * 2) < 0.0001);
      }
    }
  }
});

it("restores default double waves across nested off and solid spans", async () => {
  const wave = 'style:text-overline-style="wave" style:text-overline-type="double" style:text-overline-width="auto"';
  const off = 'style:text-overline-style="none" style:text-overline-type="none"';
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${wave}/></style:default-style>` + style("Solid", "text", decoration("auto")) + style("Off", "text", off) + style("Absent", "text") + style("Wave", "text", wave);
  for (const body of ['<text:p>A<text:span text:style-name="Solid">B<text:span text:style-name="Absent">B</text:span><text:span text:style-name="Wave">A</text:span>B</text:span>A<text:s text:c="2"/><text:span text:style-name="Off">C<text:span text:style-name="Wave">A</text:span>C</text:span>A</text:p>']) {
    const actual = await convert(document(body, styles));
    const plain = await convert(document(body, styles.replaceAll(wave, off)));
    sameGlyphs(actual, plain);
    assert.ok(actual.paths.some(path => path.segments.some(segment => segment.kind === "cubic")));
    for (const glyph of actual.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = actual.paths.filter(path => {
        const first = path.segments[0], last = path.segments.at(-1);
        return first?.kind === "move" && last && "x" in last && first.x <= middle && last.x >= middle && (Math.abs(first.y - glyph.baselineY - 14.9) < 0.01 || Math.abs(first.y - glyph.baselineY - 14.15) < 0.01 || Math.abs(first.y - glyph.baselineY - 15.2) < 0.01);
      });
      assert.equal(paths.length, glyph.unicode === "C" ? 0 : glyph.unicode === "B" ? 1 : 2, glyph.unicode);
      if (paths.length && glyph.unicode === "A") assert.equal(paths[0]!.segments[1]!.kind, "cubic");
    }
  }
});
it("confines double waves to the selected span and preserves neighboring glyphs", async () => {
  const wave = 'style:text-overline-style="wave" style:text-overline-type="double" style:text-overline-width="auto"';
  const off = 'style:text-overline-style="none" style:text-overline-type="none"';
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' + style("Wave", "text", wave) + style("Off", "text", off);
  const body = '<text:p>Before<text:span text:style-name="Wave">Abc Def</text:span>After</text:p>';
  const actual = await convert(document(body, styles));
  const plain = await convert(document(body, styles.replaceAll(wave, off)));
  const reset = await convert(document(body.replace("Abc Def", '<text:span text:style-name="Off">Abc Def</text:span>'), styles));
  sameGlyphs(actual, plain);
  sameGlyphs(actual, reset);
  assert.deepEqual(plain.paths, []);
  assert.deepEqual(reset.paths, []);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAbc DefAfter");
  assert.equal(actual.paths.length, 2);
  const left = actual.glyphs[6]!.matrix[4] - 0.1, last = actual.glyphs[12]!;
  const right = last.matrix[4] + last.advanceWidth - 0.1;
  for (const path of actual.paths) {
    assert.equal(path.strokeWidth, 0.05);
    assert.deepEqual(path.strokeColor, actual.glyphs[6]!.color);
    const first = path.segments[0], end = path.segments.at(-1);
    assert.ok(first?.kind === "move" && end?.kind === "cubic");
    assert.ok(Math.abs(first.x - left) < 0.01);
    // Writer finishes the last half-wave, at most 2.4pt beyond the text advance.
    assert.ok(end.x >= right - 0.1 && end.x < right + 2.4);
    assert.ok(path.segments.slice(1).every(segment => segment.kind === "cubic"));
  }
});

it("retains double-wave overline and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:text-overline-style="wave" style:text-overline-type="double" style:text-overline-width="auto"')}${style("Reset", "text", 'style:text-overline-style="none"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.overline]);
    assert.deepEqual(spans, [[0, 16386, "double-wave"], [16386, 2, "double-wave"], [16388, 1, false], [16389, 1, "double-wave"]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on double-wave overline ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", 'style:text-overline-style="wave" style:text-overline-type="double"')), previous = encode("previous PDF");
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
