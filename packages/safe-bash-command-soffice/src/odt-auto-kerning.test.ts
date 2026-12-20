import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync" = "command") {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    if (route !== "async" && route !== "sync") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(route === "async" || route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Enabled-minus-disabled glyph origins from LibreOffice WASM 2.7.2 at 18pt.
const samples = [
  {family: "Arial", deltas: [0, -1.314003, -1.314003, -1.620003, -3.600006, -3.600007, -3.600006, -4.266007]},
  {family: "Times New Roman", deltas: [0, -2.321998, -2.645996, -2.969993, -4.211991, -4.211991, -4.535988, -6.515991]},
  {family: "Courier New", deltas: [0, 0, 0, 0, 0, 0, 0, 0]}
];
for (const route of ["command", "sync"] as const)
for (const sample of route === "sync" ? samples.filter(sample => sample.family === "Arial") : samples) it(`retains ${sample.family} automatic kerning through paragraph, inherited and span styles (${route})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${sample.family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const enabled = 'style:letter-kerning="true"';
  const styles = defaults + style("Base", "paragraph", enabled);
  const automatic = style("Direct", "paragraph", enabled) + style("Child", "paragraph", "", "Base") +
    style("Span", "text", enabled) + style("Reset", "text", 'style:letter-kerning="false"') + style("Off", "paragraph", 'style:letter-kerning="false"', "Base");
  const body = '<text:p>AV To WA</text:p><text:p text:style-name="Direct">AV To WA</text:p><text:p text:style-name="Child">AV To WA</text:p><text:p><text:span text:style-name="Span">AV To WA</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">AV To WA</text:span></text:p><text:p text:style-name="Off">AV To WA</text:p>';
  const page = (await convert(document(body, styles, automatic), route)).getPage(0).evaluateDisplayList();
  const lines = [...new Set(page.glyphs.map(g => g.baselineY))].map(y => page.glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 6);
  for (const [lineIndex, glyphs] of lines.entries()) {
    assert.equal(glyphs.map(g => g.unicode).join(""), "AV To WA");
    for (const [index, glyph] of glyphs.entries()) {
      const original = lines[0]![index]!;
      assert.equal(glyph.fontSize, 18);
      if (route === "sync") assert.ok(["Helvetica", "LiberationSans"].includes(glyph.fontName), glyph.fontName);
      else assert.equal(glyph.fontName, original.fontName);
      assert.deepEqual(glyph.color, original.color);
      if (route === "command") assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      const delta = glyph.matrix[4] - glyphs[0]!.matrix[4] - (original.matrix[4] - lines[0]![0]!.matrix[4]);
      const expected = lineIndex > 0 && lineIndex < 4 ? sample.deltas[index]! : 0;
      assert.ok(Math.abs(delta - expected) < 0.07, `${lineIndex}:${index}: ${delta} versus ${expected}`);
    }
  }
});

for (const route of ["command", "file", "async", "sync"] as const)
it(`restores nested kerning independently of letter spacing (${route})`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' +
    style("On", "paragraph", 'style:letter-kerning="true" fo:letter-spacing="1.5pt"') + style("Span", "text", 'style:letter-kerning="true"') + style("Child", "text", "", "Span") +
    style("Reset", "text", 'style:letter-kerning="false"');
  const body = '<text:p text:style-name="On">AV<text:span text:style-name="Reset">AV<text:span text:style-name="Child">A<text:span>V</text:span></text:span>AV</text:span>AV</text:p><text:p>AV</text:p>';
  const glyphs = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles.replaceAll('style:letter-kerning="true"', 'style:letter-kerning="false"')), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "AV".repeat(6));
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontSize, 18);
    if (route === "sync") assert.ok(["Helvetica", "LiberationSans"].includes(glyph.fontName), glyph.fontName);
    else assert.equal(glyph.fontName, plain[index]!.fontName);
    assert.deepEqual(glyph.color, plain[index]!.color);
  }
  for (let pair = 0; pair < 6; pair++) {
    const at = pair * 2;
    const delta = glyphs[at + 1]!.matrix[4] - glyphs[at]!.matrix[4] - (plain[at + 1]!.matrix[4] - plain[at]!.matrix[4]);
    assert.ok(Math.abs(delta - ([0, 2, 4].includes(pair) ? -1.314003 : 0)) < 0.04, `${pair}: ${delta}`);
  }
  assert.deepEqual(glyphs.slice(-2), plain.slice(-2));
});

it("measures and paints equivalent split runs and explicit spaces when wrapping", async () => {
  const styles = style("On", "paragraph", 'style:letter-kerning="true" fo:font-family="Arial" fo:font-size="18pt"');
  const body = (text: string) => `<text:p text:style-name="On">${text}</text:p>`;
  const text = "AV To WA ".repeat(10).trimEnd();
  const plain = (await convert(document(body(text), styles))).getPage(0).evaluateDisplayList();
  const split = (await convert(document(body(text.replaceAll("AV To WA", 'A<text:span>V T</text:span>o<text:s/>W<text:span>A</text:span>')), styles))).getPage(0).evaluateDisplayList();
  assert.deepEqual(split.glyphs, plain.glyphs);
  const disabled = (await convert(document(body(text), styles.replace('style:letter-kerning="true"', 'style:letter-kerning="false"')))).getPage(0).evaluateDisplayList();
  const firstLine = (glyphs: typeof plain.glyphs) => glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY).map(g => g.unicode).join("");
  assert.ok(new Set(plain.glyphs.map(g => g.baselineY)).size > 1);
  assert.ok(firstLine(plain.glyphs).length > firstLine(disabled.glyphs).length, "kerned width fits more text on the first line");
});

it("retains automatic kerning and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:letter-kerning="true"')}${style("Reset", "text", 'style:letter-kerning="false"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.autoKerning]);
    assert.deepEqual(spans, [[0, 16386, true], [16386, 2, true], [16388, 1, false], [16389, 1, true]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on automatic kerning ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", 'style:letter-kerning="true"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel kerning conversion");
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
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties style:letter-kerning="true"/></style:default-style>' +
    style("On", "paragraph", 'style:letter-kerning="true"') + style("Off", "paragraph", 'style:letter-kerning="false"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'style:letter-kerning="false"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).autoKerning);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false, true, undefined, false]).flat());
    controller.abort(new Error("stop kerning retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop kerning retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const defaultKerning of [undefined, true, false])
it(`preserves synchronous kerning presence, inheritance and resets with default ${defaultKerning}`, () => {
  const defaults = defaultKerning === undefined ? "" : `<style:default-style style:family="paragraph"><style:text-properties style:letter-kerning="${defaultKerning}"/></style:default-style>`;
  const named = defaults + style("On", "paragraph", 'style:letter-kerning="true"') +
    style("Off", "paragraph", 'style:letter-kerning="false"', "On") +
    style("Span", "text", 'style:letter-kerning="true"') + style("Child", "text", "", "Span") +
    style("Reset", "text", 'style:letter-kerning="false"', "Span") + style("ResetChild", "text", "", "Reset");
  const automatic = style("Direct", "paragraph", 'style:letter-kerning="true"') + style("Inherited", "paragraph", "", "On") + style("Disabled", "paragraph", "", "Off");
  const content = encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>
    <text:p>plain</text:p><text:p text:style-name="Direct">direct</text:p><text:p text:style-name="Inherited">inherited</text:p><text:p text:style-name="Disabled">disabled</text:p>
    <text:p>before<text:span text:style-name="Child">on<text:span>nested</text:span><text:span text:style-name="ResetChild">off<text:span>nested off</text:span></text:span>on again</text:span>after</text:p>
    </office:text></office:body></office:document-content>`);
  const resources = new Map([["styles.xml", encode(`<office:document-styles ${namespaces}><office:styles>${named}</office:styles></office:document-styles>`)]]);
  const blocks = odtPdfBlocks(content, resources);
  assert.deepEqual(blocks.slice(0, 4).map(block => block.styles?.[0]?.autoKerning), [defaultKerning, true, true, false]);
  const mixed = blocks[4]!;
  assert.equal(mixed.text, "beforeonnestedoffnested offon againafter");
  assert.deepEqual(mixed.styles?.map(span => [mixed.text!.slice(span.start, span.end), span.autoKerning]), [
    ...(defaultKerning === undefined ? [] : [["before", defaultKerning]]),
    ["on", true], ["nested", true], ["off", false], ["nested off", false], ["on again", true],
    ...(defaultKerning === undefined ? [] : [["after", defaultKerning]])
  ]);
});
