import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (width: string, type = "single") => `style:text-line-through-style="solid" style:text-line-through-type="${type}" style:text-line-through-width="${width}"`;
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

// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev 24.8.8.0.0
// Emscripten): A<Mark>BC</Mark>D. Positions below are top-origin PDF points.
for (const [family, size, top, width] of [
  ["Courier New", 18, 64.8, 2.5], ["Arial", 18, 66.2, 1.9], ["Times New Roman", 12, 62.1, 1.3]
] as const) it(`uses the physical-font local baseline for retained bold strike in ${family}`, async () => {
  const body = '<text:p>A<text:span text:style-name="Mark">BC</text:span>D</text:p>';
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:color="#3466A3"/></style:default-style>`;
  const inputFor = (weight: string) => createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${defaults}${style("Mark", "text", decoration(weight))}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
  const input = inputFor("bold");
  const marked = await convert(input);
  const auto = await convert(inputFor("auto"));
  assert.equal(marked.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  assert.equal(marked.paths.length, 1);
  assert.equal(auto.paths.length, 1);
  const line = marked.paths[0]!, control = auto.paths[0]!;
  const [start, end] = line.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.equal(line.strokeWidth, width);
  assert.equal(start.y, end.y);
  assert.ok(Math.abs(marked.height - start.y - top) < 0.00001,
    `bold strike top ${marked.height - start.y}, expected ${top}`);
  assert.deepEqual(line.segments.map(point => "y" in point ? point.y : undefined),
    control.segments.map(point => "y" in point ? point.y : undefined), "bold and auto share the physical strike center");
  assert.deepEqual(line.strokeColor, marked.glyphs[1]!.color);
  if (family === "Courier New") {
    assert.deepEqual(marked.glyphs, auto.glyphs);
    assert.deepEqual(line.segments, control.segments);
    assert.deepEqual([start.x, end.x].map(value => Math.round(value * 1e6) / 1e6), [64.9, 86.5]);
    assert.deepEqual(marked.glyphs.map(glyph => Math.round(glyph.matrix[4] * 1e6) / 1e6), [54.1, 64.9, 75.7, 86.5]);
    // The genuine synchronous export is an independently accepted control.
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    const sync = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
    const appearance = (page: typeof marked) => page.glyphs.map(glyph => ({
      text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize,
      matrix: glyph.matrix.map(value => Math.round(value * 1e6) / 1e6),
      color: Object.values(glyph.color).map(value => Math.round(value * 1e6) / 1e6)
    }));
    assert.deepEqual(appearance(marked), appearance(sync));
    const syncLine = sync.paths[0]!;
    for (const [index, point] of line.segments.entries()) {
      const expected = syncLine.segments[index]!;
      assert.ok("x" in point && "x" in expected);
      assert.ok(Math.abs(point.x - expected.x) < 0.00001 && Math.abs(point.y - expected.y) < 0.00001);
    }
    assert.equal(line.strokeWidth, syncLine.strokeWidth);
  }
});

// Recorded LibreOffice WASM 2.7.2: bold solid/single strikethroughs at 18pt
// are 1.9pt in Arial, 2pt in Times and 2.5pt in Courier; auto explicitly resets width.
for (const [family, width, edges] of [
  ["Arial", 1.9, [54.1, 85.114, 90.118, 118.126]],
  ["Times New Roman", 2, [54.1, 84.088, 88.588, 115.57]],
  ["Courier New", 2.5, [54.1, 86.5, 97.3, 129.7]]
] as const)
it(`preserves bold strikethrough through direct, inherited, span and reset styles (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" ${decoration("auto")}/></style:default-style>`;
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const styles = defaults + style("Base", "paragraph", decoration("bold"));
  const automatic = style("Direct", "paragraph", decoration("bold")) + style("Child", "paragraph", "", "Base") + style("Span", "text", decoration("bold")) + style("Reset", "text", decoration("auto")) + style("Off", "paragraph", decoration("auto"), "Base");
  const actual = await convert(document(body, styles, automatic));
  const plain = await convert(document(body, styles.replaceAll('width="bold"', 'width="auto"'), automatic.replaceAll('width="bold"', 'width="auto"')));
  const appearance = (page: typeof actual) => page.glyphs.map(glyph => ({
    text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color,
    matrix: glyph.matrix.map(value => Math.round(value * 1e9) / 1e9), advance: glyph.advanceWidth
  }));
  assert.deepEqual(appearance(actual), appearance(plain), "width must not move or repaint glyphs");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(6));
  const baselines = [...new Set(actual.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, 6);
  for (const [row, baseline] of baselines.entries()) {
    const paths = actual.paths.filter(path => {
      const start = path.segments[0];
      return start?.kind === "move" && start.y > baseline && start.y < baseline + 9;
    });
    if (row === 0 || row >= 4) {
      assert.deepEqual(paths, [plain.paths[row]], "explicit auto resets to the ordinary single strike");
      continue;
    }
    // Preserve the existing bold word/space fragments independently of the
    // ordinary single strike's joined physical-width correction.
    assert.equal(paths.length, 3);
    for (const [index, path] of paths.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - edges[index]!) < 1e-9);
      assert.ok(Math.abs(end.x - edges[index + 1]!) < 1e-9);
      assert.equal(start.y, end.y);
      assert.equal(path.strokeWidth, width);
      assert.ok(Math.abs(start.y - baseline - (family === "Courier New" ? 4.2 : 4.7)) < 0.001,
        "bold strike uses the physical-font device position");
      assert.deepEqual(path.strokeColor, plain.paths[row]!.strokeColor);
      assert.deepEqual(path.dashArray ?? [], []);
    }
  }
});

for (const shaped of [false, true])
it(`restores bold strikethrough across nested spans, spaces, tabs, wrapping and double/off overrides (shaped=${shaped})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" ${decoration("auto")} style:text-underline-style="solid" style:text-underline-color="#D02030"/></style:default-style>`;
  const styles = defaults + style("Bold", "text", decoration("bold")) + style("Child", "text", "", "Bold") + style("Reset", "text", decoration("auto")) + style("Double", "text", decoration("bold", "double")) + style("Off", "text", 'style:text-line-through-style="none" style:text-line-through-type="none"');
  const body = '<text:p>A<text:span text:style-name="Bold">B<text:s text:c="2"/>B<text:tab/>B<text:span text:style-name="Reset">C<text:span text:style-name="Child">D<text:span>D</text:span></text:span>C</text:span>B<text:span text:style-name="Double">E</text:span>B<text:span text:style-name="Off">F</text:span>B<text:line-break/>B</text:span>A ' + '<text:span text:style-name="Bold">BBBB BBBB BBBB BBBB BBBB BBBB BBBB BBBB BBBB BBBB</text:span> A</text:p><text:p>A</text:p>';
  const content = shaped ? body.replaceAll("<text:p>", "<text:p>&#x200e;") : body;
  const actual = await convert(document(content, styles));
  const plain = await convert(document(content, styles.replaceAll('width="bold"', 'width="auto"')));
  // Completed portions can differ below a PDF float ULP without changing
  // glyphs, selected fonts or their painted positions.
  assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix.map(Math.fround)]),
    plain.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix.map(Math.fround)]));
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2);
  const underlines = (page: typeof actual) => page.paths.filter(path => {
    const start = path.segments[0];
    return start?.kind === "move" && page.glyphs.some(glyph => start.y < glyph.baselineY && start.y > glyph.baselineY - 5);
  });
  // Style changes may split a continuous underline into adjacent PDF strokes.
  const ink = (paths: typeof actual.paths) => {
    const lines: {left: number; right: number; y: number; width: number | undefined; color: unknown}[] = [];
    for (const path of paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const previous = lines.at(-1);
      if (previous && Math.abs(previous.right - start.x) < 0.00001 && previous.y === start.y && previous.width === path.strokeWidth) previous.right = end.x;
      else lines.push({left: start.x, right: end.x, y: start.y, width: path.strokeWidth, color: path.strokeColor});
      assert.deepEqual(lines.at(-1)!.color, path.strokeColor);
    }
    return lines;
  };
  assert.deepEqual(ink(underlines(actual)), ink(underlines(plain)), "underline ink must not change");
  for (const glyph of actual.glyphs.filter(g => "ABCDEF".includes(g.unicode))) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = (page: typeof actual) => page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
    });
    const paths = strokes(actual);
    assert.equal(paths.length, glyph.unicode === "E" ? 2 : glyph.unicode === "F" ? 0 : 1, glyph.unicode);
    if ("BD".includes(glyph.unicode)) assert.equal(paths[0]!.strokeWidth, 1.9);
    else {
      const controls = strokes(plain);
      assert.deepEqual(paths.map(path => path.strokeWidth), controls.map(path => path.strokeWidth), "double wins over bold; auto/off and neighbors stay unchanged");
      assert.deepEqual(paths.map(path => path.segments.map(segment => "y" in segment ? segment.y : undefined)), controls.map(path => path.segments.map(segment => "y" in segment ? segment.y : undefined)));
    }
    for (const path of paths) assert.deepEqual(path.strokeColor, strokes(plain)[0]!.strokeColor);
  }
});

it("preserves exact underline endpoints at named strike portions beside a tab", async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${decoration("auto")} style:text-underline-style="solid" style:text-underline-color="#D02030"/></style:default-style>`;
  const body = '<text:p>A<text:span text:style-name="Mark">BC</text:span>D<text:tab/>E</text:p>';
  const actual = await convert(document(body, defaults + style("Mark", "text", decoration("bold"))));
  const control = await convert(document(body, defaults + style("Mark", "text", decoration("auto"))));
  assert.deepEqual(actual.glyphs, control.glyphs);
  const underlines = (page: typeof actual) => page.paths.filter(path => path.strokeColor?.r === 208 / 255);
  assert.ok(underlines(actual).length > 0);
  assert.deepEqual(underlines(actual), underlines(control), "physical portion origins preserve every underline endpoint");
});

it("retains bold strikethrough and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", decoration("bold"))}${style("Reset", "text", decoration("auto"))}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.strike]);
    assert.deepEqual(spans, [[0, 16386, "bold"], [16386, 2, "bold"], [16388, 1, true], [16389, 1, "bold"]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on bold strikethrough ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", decoration("bold"))), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel strikethrough conversion");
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

it("preserves bold strikethrough through the async SDK", async () => {
  const input = document('<text:p text:style-name="Strike">Abc Def</text:p>', style("Strike", "paragraph", 'fo:font-family="Arial" fo:font-size="18pt" ' + decoration("bold")));
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Abc Def");
  assert.ok(page.paths.length > 0);
  assert.ok(page.paths.every(path => path.strokeWidth === 1.9));
});
