import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/odt-emphasis/metrics.json" with {type: "json"};
import belowMeasurements from "./fixtures/odt-emphasis/below-metrics.json" with {type: "json"};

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
// Enabled direct/inherited/span controls have the same marks and baseline in each font.
for (const [position, samples] of [["above", measurements], ["below", belowMeasurements]] as const)
for (const sample of samples)
it(`retains direct, inherited, span and reset dot ${position} emphasis (${sample.family})`, async () => {
  const base = `fo:font-family="${sample.family}" fo:font-size="18pt" fo:color="#3466A3"`;
  const enabled = `style:text-emphasize="dot ${position}"`, off = 'style:text-emphasize="none"';
  const plain = (await convert(document('<text:p text:style-name="Base">Test</text:p>', style("Base", "paragraph", base)))).getPage(0).evaluateDisplayList();
  for (const mode of ["plain", "direct", "inherited", "span", "reset", "off", "over-sibling", "sibling-reset"]) {
    const marked = ["direct", "inherited", "span", "over-sibling"].includes(mode);
    const styles = style("Base", "paragraph", base + (mode === "inherited" ? ` ${enabled}` : mode === "over-sibling" || mode === "sibling-reset" ? ' style:text-emphasize="dot above"' : ""));
    const automatic = style("P", "paragraph", mode === "direct" || mode === "reset" || mode === "over-sibling" ? enabled : mode === "off" || mode === "sibling-reset" ? off : "", "Base") +
      style("T", "text", mode === "span" ? enabled : off);
    const body = `<text:p text:style-name="P">${mode === "span" || mode === "reset" ? '<text:span text:style-name="T">Test</text:span>' : "Test"}</text:p>`;
    const pdf = await convert(document(body, styles, automatic)), actual = pdf.getPage(0).evaluateDisplayList();
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Test");
    assert.equal(actual.paths.length, marked ? 4 : 0, mode);
    for (const [index, glyph] of actual.glyphs.entries()) {
      const control = plain.glyphs[index]!;
      assert.equal(glyph.fontName, control.fontName); assert.equal(glyph.fontSize, 18);
      assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      close(glyph.matrix[4], control.matrix[4], "unchanged horizontal origin", 1e-8);
      close(glyph.advanceWidth, control.advanceWidth, "unchanged advance", 1e-8);
      close(glyph.matrix[4], sample.glyphX[index]!, "recorded origin");
      close(792 - glyph.baselineY, marked ? sample.baseline : 792 - control.baselineY, "baseline including emphasis", 0.051);
    }
    if (!marked) assert.deepEqual(actual.glyphs, plain.glyphs);
    for (const [index, path] of actual.paths.entries()) {
      assert.deepEqual(path.fillColor, actual.glyphs[index]!.color);
      const points = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
      const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
      for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, "recorded dot bounds", 0.2);
      assert.equal(path.segments.filter(s => s.kind === "close").length, 1);
    }
  }
});

// Recorded WASM accepts omitted/reordered position, but rejects the two-space spelling.
for (const spelling of ["dot", "above dot", "dot  above"])
it(`preserves dot emphasis grammar and inheritance for ${JSON.stringify(spelling)}`, async () => {
  const base = 'fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"';
  const plain = (await convert(document('<text:p text:style-name="Base">Test</text:p>', style("Base", "paragraph", base)))).getPage(0).evaluateDisplayList();
  const canonical = (await convert(document('<text:p text:style-name="Base">Test</text:p>', style("Base", "paragraph", `${base} style:text-emphasize="dot above"`)))).getPage(0).evaluateDisplayList();
  assert.equal(canonical.paths.length, 4);
  close(plain.glyphs[0]!.baselineY - canonical.glyphs[0]!.baselineY, 5, "above line reserve", 0.051);
  for (const mode of ["plain", "direct", "inherited", "span", "reset", "off", "sibling", "over-sibling", "sibling-reset"]) {
    const enabled = `style:text-emphasize="${spelling}"`, off = 'style:text-emphasize="none"';
    const styles = style("Base", "paragraph", `${base} ` + (mode === "inherited" || mode === "off" ? enabled : mode.includes("sibling") ? 'style:text-emphasize="dot above"' : off));
    const automatic = style("P", "paragraph", ["direct", "reset", "over-sibling", "sibling-reset"].includes(mode) ? enabled : mode === "off" ? off : "", "Base") +
      style("T", "text", mode === "span" ? enabled : mode === "sibling-reset" ? 'style:text-emphasize="dot above"' : off);
    const body = `<text:p text:style-name="P">${["span", "reset", "sibling-reset"].includes(mode) ? '<text:span text:style-name="T">Test</text:span>' : "Test"}</text:p>`;
    const actual = (await convert(document(body, styles, automatic))).getPage(0).evaluateDisplayList();
    const marked = mode.includes("sibling") || spelling !== "dot  above" && ["direct", "inherited", "span"].includes(mode);
    const expected = marked ? canonical : plain;
    assert.deepEqual(actual.glyphs, expected.glyphs, mode);
    assert.deepEqual(actual.paths, expected.paths, mode);
  }
});

for (const [emphasis, offset] of [["dot above", 20.6], ["dot below", -8], ["dot", 20.6], ["above dot", 20.6]] as const)
for (const route of ["command", "file", "async"] as const)
it(`restores nested ${emphasis} emphasis without marking spaces or adjacent runs (${route})`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' +
    style("On", "text", `style:text-emphasize="${emphasis}"`) + style("Child", "text", "", "On") + style("Reset", "text", 'style:text-emphasize="none"');
  const body = '<text:p>A<text:span text:style-name="On">B<text:s text:c="2"/>B<text:span text:style-name="Reset">C<text:span text:style-name="Child">D<text:span>D</text:span></text:span>C</text:span>B<text:tab/>B<text:line-break/>B</text:span>A</text:p><text:p>A</text:p>';
  const actual = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body, styles.replaceAll(`style:text-emphasize="${emphasis}"`, 'style:text-emphasize="none"')), route)).getPage(0).evaluateDisplayList();
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), plain.glyphs.map(g => g.unicode).join(""));
  assert.equal(actual.paths.length, actual.glyphs.filter(g => "BD".includes(g.unicode)).length);
  for (const [index, glyph] of actual.glyphs.entries()) {
    const control = plain.glyphs[index]!;
    assert.equal(glyph.fontName, control.fontName); assert.equal(glyph.fontSize, control.fontSize);
    assert.deepEqual(glyph.color, control.color);
    close(glyph.matrix[4], control.matrix[4], "unchanged spacing", 1e-8);
    close(glyph.advanceWidth, control.advanceWidth, "unchanged advance", 1e-8);
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const dots = actual.paths.filter(path => {
      const points = path.segments.flatMap(s => "x" in s ? [s] : []);
      return points.some(p => p.x >= glyph.matrix[4] && p.x <= middle + glyph.advanceWidth / 2)
        && Math.abs(Math.min(...points.map(p => p.y)) - glyph.baselineY - offset) < 0.1;
    });
    assert.equal(dots.length, "BD".includes(glyph.unicode) ? 1 : 0, glyph.unicode);
  }
});

it("keeps dots and line clearance through wrapping and combining characters", async () => {
  const styles = style("On", "paragraph", 'style:text-emphasize="dot above" fo:font-family="Arial" fo:font-size="18pt"');
  const body = `<text:p text:style-name="On">${"ÁB CD ".repeat(20).trimEnd()}</text:p>`;
  const actual = (await convert(document(body, styles))).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body, styles.replace('dot above', 'none')))).getPage(0).evaluateDisplayList();
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), plain.glyphs.map(g => g.unicode).join(""));
  const baselines = [...new Set(actual.glyphs.map(g => g.baselineY))], control = [...new Set(plain.glyphs.map(g => g.baselineY))];
  assert.ok(baselines.length > 1);
  assert.equal(baselines.length, control.length);
  assert.equal(actual.paths.length, 80);
  for (let i = 1; i < baselines.length; i++) close(baselines[i - 1]! - baselines[i]! - (control[i - 1]! - control[i]!), 5, "extra line clearance", 0.051);
});

it("retains emphasis and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:text-emphasize="dot above"')}${style("Reset", "text", 'style:text-emphasize="none"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.emphasis]);
    assert.deepEqual(spans, [[0, 16386, 1], [16386, 2, 1], [16388, 1, 0], [16389, 1, 1]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const emphasis of ["dot above", "dot below", "dot", "above dot"] as const)
for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on ${emphasis} emphasis ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", `style:text-emphasize="${emphasis}"`)), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel emphasis conversion");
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
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties style:text-emphasize="dot above"/></style:default-style>' +
    style("On", "paragraph", 'style:text-emphasize="dot above"') + style("Off", "paragraph", 'style:text-emphasize="none"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'style:text-emphasize="none"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).emphasis);
    assert.deepEqual(actual, Array.from({length: 20}, () => [1, 0, 1, undefined, 0]).flat());
    controller.abort(new Error("stop emphasis retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop emphasis retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

it("reserves descent for dot below without moving the first baseline", async () => {
  const body = '<text:p text:style-name="On">Test</text:p><text:p>Following</text:p>';
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:default-style>' +
    style("On", "paragraph", 'style:text-emphasize="dot below"');
  const actual = (await convert(document(body, styles))).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body, styles.replace("dot below", "none")))).getPage(0).evaluateDisplayList();
  assert.equal(actual.paths.length, 4);
  close(actual.glyphs[0]!.baselineY, plain.glyphs[0]!.baselineY, "unchanged first baseline", 1e-8);
  // Recorded WASM baselines: 70.900024, 96.650024 (plain following: 91.599976).
  close(792 - actual.glyphs[4]!.baselineY, 96.650024, "following baseline", 0.051);
  close(plain.glyphs[4]!.baselineY - actual.glyphs[4]!.baselineY, 5.05, "extra descent", 0.051);
});
