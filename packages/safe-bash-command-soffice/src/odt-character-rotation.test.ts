import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/odt-character-rotation/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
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
function close(actual: number, expected: number, label: string, tolerance = 0.15) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Direct, inherited and span controls share these rotated glyph origins.
for (const sample of measurements)
it(`retains 90-degree character rotation and explicit resets (${sample.family})`, async () => {
  const base = `fo:font-family="${sample.family}" fo:font-size="18pt" fo:color="#3466A3"`;
  const enabled = 'style:text-rotation-angle="90" style:text-rotation-scale="line-height"', off = 'style:text-rotation-angle="0"';
  const plain = (await convert(document('<text:p text:style-name="Base">Test</text:p>', style("Base", "paragraph", base)))).getPage(0).evaluateDisplayList();
  for (const mode of ["plain", "direct", "inherited", "span", "reset", "off"]) {
    const rotated = ["direct", "inherited", "span"].includes(mode);
    const styles = style("Base", "paragraph", base + (mode === "inherited" ? ` ${enabled}` : ""));
    const automatic = style("P", "paragraph", mode === "direct" || mode === "reset" ? enabled : mode === "off" ? off : "", "Base") +
      style("T", "text", mode === "span" ? enabled : off);
    const body = `<text:p text:style-name="P">${mode === "span" || mode === "reset" ? '<text:span text:style-name="T">Test</text:span>' : "Test"}</text:p>`;
    const pdf = await convert(document(body, styles, automatic)), actual = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.getPages().length, 1);
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Test");
    assert.equal(actual.paths.length, 0);
    for (const [index, glyph] of actual.glyphs.entries()) {
      assert.equal(glyph.fontName, plain.glyphs[index]!.fontName); assert.equal(glyph.fontSize, 18);
      assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      assert.deepEqual(glyph.matrix.slice(0, 4), rotated ? [0, 1, -1, 0] : [1, 0, 0, 1], mode);
      if (rotated) {
        close(glyph.matrix[4], sample.origins[index]![0]!, "recorded rotated x");
        close(792 - glyph.matrix[5], sample.origins[index]![1]!, "recorded rotated y");
      }
    }
    if (!rotated) assert.deepEqual(actual.glyphs, plain.glyphs);
  }
});

it("restores nested rotation and leaves neighboring runs horizontal", async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' +
    style("On", "text", 'style:text-rotation-angle="90"') + style("Child", "text", "", "On") + style("Reset", "text", 'style:text-rotation-angle="0"');
  const body = '<text:p>A<text:span text:style-name="On">B<text:s text:c="2"/>B<text:span text:style-name="Reset">C<text:span text:style-name="Child">D<text:span>D</text:span></text:span>C</text:span>B<text:tab/>B<text:line-break/>B</text:span>A</text:p><text:p>A</text:p>';
  const actual = (await convert(document(body, styles))).getPage(0).evaluateDisplayList();
  assert.equal(actual.glyphs.map(g => g.unicode).join("").split(" ").join(""), "ABBCDDCBBBAA");
  const plain = (await convert(document(body, styles.replaceAll('style:text-rotation-angle="90"', 'style:text-rotation-angle="0"')))).getPage(0).evaluateDisplayList();
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), plain.glyphs.map(g => g.unicode).join(""));
  for (const [index, glyph] of actual.glyphs.entries()) {
    assert.equal(glyph.fontSize, 18);
    assert.equal(glyph.fontName, plain.glyphs[index]!.fontName);
    assert.deepEqual(glyph.color, plain.glyphs[index]!.color);
    assert.deepEqual(glyph.matrix.slice(0, 4), "BD ".includes(glyph.unicode) ? [0, 1, -1, 0] : [1, 0, 0, 1], glyph.unicode);
  }
});

for (const route of ["file", "async"] as const)
it(`exposes ODT character rotation through ${route}`, async () => {
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'style:text-rotation-angle="90"'));
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Test");
  assert.ok(glyphs.every(g => g.matrix[0] === 0 && g.matrix[1] === 1));
});

it("keeps rotated portions intact across adjacent spans and XML spaces", async () => {
  const styles = style("On", "paragraph", 'style:text-rotation-angle="90" fo:font-family="Arial" fo:font-size="18pt"');
  const continuous = (await convert(document('<text:p text:style-name="On">Ab Cd</text:p>', styles))).getPage(0).evaluateDisplayList();
  const split = (await convert(document('<text:p text:style-name="On">A<text:span>b</text:span><text:s/>C<text:span>d</text:span></text:p>', styles))).getPage(0).evaluateDisplayList();
  assert.deepEqual(split.glyphs, continuous.glyphs);
  assert.ok(split.glyphs.every(g => g.matrix[0] === 0));
});

it("retains rotation and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:text-rotation-angle="90"')}${style("Reset", "text", 'style:text-rotation-angle="0"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.rotation]);
    assert.deepEqual(spans, [[0, 16386, true], [16386, 2, true], [16388, 1, undefined], [16389, 1, true]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on rotation ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", 'style:text-rotation-angle="90"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel rotation conversion");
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
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties style:text-rotation-angle="90"/></style:default-style>' +
    style("On", "paragraph", 'style:text-rotation-angle="90"') + style("Off", "paragraph", 'style:text-rotation-angle="0"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'style:text-rotation-angle="0"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).rotation);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false, true, undefined, false]).flat());
    controller.abort(new Error("stop rotation retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop rotation retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
