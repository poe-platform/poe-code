import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array, route: "command" | "file" | "async" = "command") {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    if (route !== "async") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 2.7.2: single solid overlines at 18pt.
for (const [family, offset, width, advance] of [["Arial", 15.2, 1, 35], ["Times New Roman", 15, 1, 30.9], ["Courier New", 13.8, 1.3, 43.2]] as const)
it(`retains direct, inherited, span and reset overlines (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const enabled = 'style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto"';
  const styles = defaults + style("Base", "paragraph", enabled);
  const automatic = style("Direct", "paragraph", enabled) + style("Child", "paragraph", "", "Base") +
    style("Span", "text", enabled) + style("Reset", "text", 'style:text-overline-style="none"') + style("Off", "paragraph", 'style:text-overline-type="none"', "Base");
  const body = '<text:p>Test</text:p><text:p text:style-name="Direct">Test</text:p><text:p text:style-name="Child">Test</text:p><text:p><text:span text:style-name="Span">Test</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Test</text:span></text:p><text:p text:style-name="Off">Test</text:p>';
  const actual = (await convert(document(body, styles, automatic))).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body, styles.replaceAll('style="solid"', 'style="none"').replaceAll('type="single"', 'type="none"'), automatic.replaceAll('style="solid"', 'style="none"').replaceAll('type="single"', 'type="none"')))).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual.glyphs, plain.glyphs, "overline must not move or repaint glyphs");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Test".repeat(6));
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.paths.length, 3);
  for (const [index, path] of actual.paths.entries()) {
    const glyph = actual.glyphs[(index + 1) * 4]!;
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.y - glyph.baselineY - offset) < 0.01);
    assert.ok(Math.abs(start.x - glyph.matrix[4]) < 0.11);
    assert.ok(Math.abs(end.x - start.x - advance) < 0.15);
    assert.equal(path.strokeWidth, width);
    assert.deepEqual(path.strokeColor, glyph.color);
    assert.deepEqual(path.dashArray ?? [], []);
  }
});

for (const route of ["command", "file", "async"] as const)
it(`restores nested overlines independently of underlines (${route})`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" style:text-underline-style="solid" style:text-underline-color="#D02030"/></style:default-style>' +
    style("On", "text", 'style:text-overline-style="solid"') + style("Child", "text", "", "On") + style("Reset", "text", 'style:text-overline-style="none"');
  const body = '<text:p>A<text:span text:style-name="On">B<text:s text:c="2"/>B<text:span text:style-name="Reset">C<text:span text:style-name="Child">D<text:span>D</text:span></text:span>C</text:span>B<text:line-break/>B</text:span>A</text:p><text:p>A</text:p>';
  const actual = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body, styles.replaceAll('style:text-overline-style="solid"', 'style:text-overline-style="none"')), route)).getPage(0).evaluateDisplayList();
  assert.equal(actual.glyphs.length, plain.glyphs.length);
  for (const [index, glyph] of actual.glyphs.entries()) {
    const control = plain.glyphs[index]!;
    assert.equal(glyph.unicode, control.unicode); assert.equal(glyph.fontName, control.fontName);
    assert.equal(glyph.fontSize, control.fontSize); assert.deepEqual(glyph.color, control.color);
    assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 1e-8);
    for (const [axis, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - control.matrix[axis]!) < 1e-8);
  }
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && Math.abs(start.y - glyph.baselineY - 15.2) < 0.01;
    });
    assert.equal(strokes.length, "BD ".includes(glyph.unicode) ? 1 : 0, glyph.unicode);
  }
  const underlines = (page: typeof actual) => page.paths.filter(path => path.strokeColor?.r === 208 / 255);
  // Compare coverage, since adding a different run property may split a stroke.
  for (const page of [actual, plain]) for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    assert.ok(underlines(page).some(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
    }));
  }
});

it("paints overlines through wrapping and shaped text", async () => {
  const styles = style("On", "paragraph", 'style:text-overline-style="solid" fo:font-family="Arial" fo:font-size="18pt"');
  for (const text of ["Test Test ".repeat(15).trimEnd(), "ÁB"]) {
    const body = `<text:p text:style-name="On">${text}</text:p>`;
    const actual = (await convert(document(body, styles))).getPage(0).evaluateDisplayList();
    const plain = (await convert(document(body, styles.replace('style="solid"', 'style="none"')))).getPage(0).evaluateDisplayList();
    assert.equal(actual.glyphs.length, plain.glyphs.length);
    for (const [index, glyph] of actual.glyphs.entries()) {
      const control = plain.glyphs[index]!;
      assert.equal(glyph.unicode, control.unicode); assert.equal(glyph.fontName, control.fontName);
      assert.equal(glyph.fontSize, control.fontSize); assert.deepEqual(glyph.color, control.color);
      for (const [axis, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - control.matrix[axis]!) < 1e-8);
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      assert.ok(actual.paths.some(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && Math.abs(start.y - glyph.baselineY - 15.2) < 0.01;
      }), glyph.unicode);
    }
  }
});

it("retains overline and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:text-overline-style="solid"')}${style("Reset", "text", 'style:text-overline-style="none"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.overline]);
    assert.deepEqual(spans, [[0, 16386, true], [16386, 2, true], [16388, 1, false], [16389, 1, true]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on overline ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", 'style:text-overline-style="solid"')), previous = encode("previous PDF");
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

it("retains inherited defaults and resets with one storage cache page", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties style:text-overline-style="solid"/></style:default-style>' +
    style("On", "paragraph", 'style:text-overline-style="solid"') + style("Off", "paragraph", 'style:text-overline-style="none"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'style:text-overline-style="none"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).overline);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false, true, undefined, false]).flat());
    controller.abort(new Error("stop overline retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop overline retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
