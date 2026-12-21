import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import timesGlyphs from "./fixtures/odt-times-underline-glyphs.json" with {type: "json"};
import metrics from "./fixtures/odt-underline-metrics.json" with {type: "json"};
import deviceMetrics from "./fixtures/odt-underline-device-height.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const underline = 'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto"';
function document(sample: typeof metrics[number] & {spanSize?: number}, mode = "paragraph", enabled = true, text = "Test", leftMargin = "0.75in") {
  const decoration = enabled ? underline : "";
  const span = mode === "span" || mode === "reset";
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "META-INF/manifest.xml": encode('<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>'),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Base" style:master-page-name="Standard"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties ${mode === "paragraph" || mode === "reset" ? decoration : ""}/></style:style><style:style style:name="T1" style:family="text"><style:text-properties ${sample.spanSize === undefined ? "" : `fo:font-size="${sample.spanSize}pt"`} ${mode === "reset" ? 'style:text-underline-style="none" style:text-underline-type="none"' : decoration}/></style:style><style:style style:name="T2" style:family="text"><style:text-properties style:text-underline-style="none" style:text-underline-type="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${span ? `<text:span text:style-name="T1">${text}</text:span>` : text}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${sample.font}" fo:font-size="${sample.size}pt" fo:font-weight="${sample.face.includes("bold") ? "bold" : "normal"}" fo:font-style="${sample.face.includes("italic") ? "italic" : "normal"}" fo:color="#3466A3" ${mode === "inherited" ? decoration : ""}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="${leftMargin}" fo:margin-top="0.75in" fo:margin-right="0.75in" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "async" = "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams})
      : await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.odt", "/input.pdf"]);
    const pdf = PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}
function check(page: Awaited<ReturnType<typeof convert>>, sample: typeof metrics[number]) {
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Test");
  assert.ok(page.glyphs.every(g => g.fontSize === sample.size));
  assert.equal(page.paths.length, 1);
  const path = page.paths[0]!, [start, end] = path.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(path.strokeWidth - sample.width) < 0.001, `stroke ${path.strokeWidth}, expected ${sample.width}`);
  assert.ok(Math.abs(page.glyphs[0]!.baselineY - start.y - sample.offset) < 0.001, `offset ${page.glyphs[0]!.baselineY - start.y}, expected ${sample.offset}`);
  assert.equal(start.y, end.y);
  if (sample.font === "Courier New") {
    // The recorded Courier stroke uses GetDrawPosition, not the logical page
    // margin. Retain the qualified span and metrics, including fractional sizes.
    assert.ok(Math.abs(start.x - page.glyphs[0]!.matrix[4]) < 0.001, "underline follows the text device origin");
    assert.ok(Math.abs(end.x - start.x - (sample.endpoints[1]! - sample.endpoints[0]!)) < 0.001, "qualified underline span");
  } else if (sample.font === "Times New Roman") {
    // These older endpoint samples retained logical layout bounds. The physical
    // stroke starts at the text device origin and has an integer 720dpi span.
    assert.ok(Math.abs(start.x - page.glyphs[0]!.matrix[4]) < 0.0001);
    const span = end.x - start.x;
    assert.ok(Math.abs(span * 10 - Math.round(span * 10)) < 0.0001);
    assert.ok(Math.abs(span - (sample.endpoints[1]! - sample.endpoints[0]!)) < 0.1);
  } else for (const [index, x] of [start.x, end.x].entries()) assert.ok(Math.abs(x - sample.endpoints[index]!) < 0.001, "recorded line endpoints");
  assert.deepEqual(path.strokeColor, page.glyphs[0]!.color);
}

// Recorded actual @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0
// Emscripten: four faces, whole/neighboring selection, underline/plain at 18pt.
// These are PDF glyph traces, not positions generated by this renderer.
function checkTimesGlyphs(page: Awaited<ReturnType<typeof convert>>, face: string, selection: string, underline: boolean) {
  const sample = timesGlyphs.find(sample => sample.face === face && sample.selection === selection && sample.underline === underline)!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), selection === "whole" ? "Test" : "BeforeTestAfter");
  for (const [index, glyph] of page.glyphs.entries()) {
    // The recorded PDF trace abbreviates the combined face name.
    assert.equal(glyph.fontName.replace("BoldItalic", "BoldItal"), sample.font);
    assert.equal(glyph.fontSize, 18);
    assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} x: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - sample.y) < 0.0001);
  }
}

// Compact recorded LibreOffice WASM 2.7.2 line metrics; endpoints record the
// previous command output except Arial, whose four postures use recorded WASM endpoints.
// Glyph origins and whole-page raster parity are separate.
for (const sample of metrics) it(`uses selected font underline metrics: ${sample.font} ${sample.size}pt ${sample.face}`, async () => {
  const actual = await convert(document(sample)), plain = await convert(document(sample, "paragraph", false));
  check(actual, sample);
  if (sample.font === "Times New Roman" && sample.size === 18) {
    checkTimesGlyphs(actual, sample.face, "whole", true);
    checkTimesGlyphs(plain, sample.face, "whole", false);
  }
  assert.deepEqual(actual.glyphs, plain.glyphs, "underline does not change font, size, color or glyph placement");
  assert.equal(plain.paths.length, 0);
});

// Recorded actual @matbee/libreoffice-converter 2.7.2, LibreOfficeDev
// 24.8.8.0.0 Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// 72 plain/underlined Test documents isolate vertical metrics at the 720dpi
// height boundary. Fractional glyph positions are a separate comparison.
for (const sample of deviceMetrics)
it(`uses device-height underline metrics: ${sample.font} ${sample.size}pt ${sample.face}`, async () => {
  const actual = await convert(document(sample, "span")), plain = await convert(document(sample, "span", false));
  assert.deepEqual(actual.glyphs, plain.glyphs, "underline preserves complete glyph geometry and outlines");
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Test");
  assert.ok(actual.glyphs.every(g => g.fontSize === sample.paintSize));
  assert.equal(actual.paths.length, 1);
  const path = actual.paths[0]!, [start, end] = path.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.equal(start.y, end.y);
  assert.equal(path.strokeWidth, sample.width);
  assert.deepEqual(path.strokeColor, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
  assert.ok(Math.abs(actual.glyphs[0]!.baselineY - start.y - sample.offset) < 0.0001,
    `offset ${actual.glyphs[0]!.baselineY - start.y}, expected ${sample.offset}`);
  if (sample.font === "Times New Roman" || sample.font === "Courier New") {
    for (const [index, x] of [start.x, end.x].entries())
      assert.ok(Math.abs(x - sample.endpoints[index]!) < 0.0001, "recorded horizontal bounds stay unchanged");
  }
});

for (const sample of deviceMetrics.filter(sample => sample.font === "Times New Roman" && sample.size === 18.25)) {
  for (const mode of ["paragraph", "inherited", "reset"])
  it(`retains device-height metrics through ${mode}: Times ${sample.face}`, async () => {
    const actual = await convert(document(sample, mode)), plain = await convert(document(sample, mode, false));
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(plain.paths.length, 0);
    if (mode === "reset") assert.deepEqual(actual, plain);
    else check(actual, {...sample, size: sample.paintSize});
  });
  it(`restores device-height metrics around a smaller span and nested reset: Times ${sample.face}`, async () => {
    const text = 'A<text:span text:style-name="T1">B<text:span text:style-name="T2">C</text:span>D</text:span>E';
    const actual = await convert(document({...sample, spanSize: 18.2}, "inherited", true, text));
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDE");
    assert.deepEqual(actual.glyphs.map(g => g.fontSize), [18.3, 18.2, 18.2, 18.2, 18.3]);
    assert.equal(actual.paths.length, 4);
    for (const [index, path] of actual.paths.entries()) {
      const glyph = actual.glyphs[[0, 1, 3, 4][index]!]!, [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const offset = index === 0 || index === 3 ? sample.offset : 2;
      assert.ok(Math.abs(glyph.baselineY - start.y - offset) < 0.0001, `local offset ${glyph.baselineY - start.y}, expected ${offset}`);
      assert.equal(start.y, end.y);
      assert.equal(path.strokeWidth, sample.width);
      assert.deepEqual(path.strokeColor, glyph.color);
      for (const [glyphIndex, candidate] of actual.glyphs.entries()) {
        const middle = candidate.matrix[4] + candidate.advanceWidth / 2;
        assert.equal(start.x < middle && end.x > middle, glyphIndex === [0, 1, 3, 4][index]);
      }
    }
  });
}

for (const sample of metrics.filter(sample => sample.size === 18 && (sample.face === "regular" || sample.font === "Times New Roman"))) {
  for (const mode of ["inherited", "span", "reset"]) it(`retains selected underline metrics for ${sample.font} ${sample.face} ${mode}`, async () => {
    const actual = await convert(document(sample, mode)), plain = await convert(document(sample, mode, false));
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(plain.paths.length, 0);
    if (mode === "reset") assert.deepEqual(actual, plain);
    else check(actual, sample);
  });
  it(`leaves neighboring text undecorated for ${sample.font} ${sample.face}`, async () => {
    const text = 'Before<text:span text:style-name="T1">Test</text:span>After';
    const actual = await convert(document(sample, "neighbors", true, text)), plain = await convert(document(sample, "neighbors", false, text));
    // Split text-show operators can differ by floating-point accumulation only.
    const appearance = (page: typeof actual) => page.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color,
      matrix: g.matrix.map(value => Math.round(value * 1e9) / 1e9), advance: Math.round(g.advanceWidth * 1e9) / 1e9}));
    if (sample.font === "Arial") {
      // Actual WASM 2.7.2 / LibreOfficeDev 24.8.8: this exact 18pt neighbor
      // fixture completes Before and Test separately. The XML is unchanged;
      // mimetype/manifest make the test archive independently loadable by Writer.
      const origins = [
        [54.099998474121094, 66.08799743652344, 76.09600067138672, 81.08200073242188, 91.09000396728516, 97.0840072631836, 107.1500015258789, 118.1300048828125, 128.13800048828125, 137.13800048828125, 142.14999389648438, 154.13800048828125, 159.12399291992188, 164.1099853515625, 174.11798095703125],
        [54.099998474121094, 66.08799743652344, 76.09600067138672, 81.08200073242188, 91.09000396728516, 97.0840072631836, 107.09201049804688, 118.07201385498047, 128.08001708984375, 137.08001708984375, 142.06600952148438, 154.05401611328125, 159.04000854492188, 164.0260009765625, 174.03399658203125]
      ];
      for (const [index, page] of [actual, plain].entries()) {
        assert.equal(page.glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
        for (const [i, glyph] of page.glyphs.entries()) {
          assert.equal(glyph.fontName, "LiberationSans");
          assert.ok(Math.abs(glyph.matrix[4] - origins[index]![i]!) < 0.0001);
          assert.ok(Math.abs(792 - glyph.baselineY - 70.9000244140625) < 0.0001);
        }
      }
    } else if (sample.font === "Times New Roman") {
      checkTimesGlyphs(actual, sample.face, "neighbors", true);
      checkTimesGlyphs(plain, sample.face, "neighbors", false);
    } else assert.deepEqual(appearance(actual), appearance(plain));
    const withoutX = (page: typeof actual) => appearance(page).map(g => ({...g, matrix: [...g.matrix.slice(0, 4), g.matrix[5]]}));
    assert.deepEqual(withoutX(actual), withoutX(plain));
    assert.equal(plain.paths.length, 0);
    assert.equal(actual.paths.length, 1);
    const path = actual.paths[0]!, [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.deepEqual(path.strokeColor, actual.glyphs[0]!.color);
    assert.ok(Math.abs(path.strokeWidth - sample.width) < 0.001);
    assert.ok(Math.abs(actual.glyphs[0]!.baselineY - start.y - sample.offset) < 0.001);
    for (const [index, glyph] of actual.glyphs.entries()) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      assert.equal(start.x < middle && end.x > middle, index >= 6 && index < 10, glyph.unicode);
    }
  });
}

for (const route of ["file", "async"] as const) it(`uses the same underline geometry through ${route}`, async () => {
  const sample = metrics.find(sample => sample.font === "Courier New" && sample.size === 18 && sample.face === "regular")!;
  check(await convert(document(sample), route), sample);
});

// Recorded actual LibreOffice WASM 2.7.2 / LibreOfficeDev 24.8.8.0.0,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0: four faces, whole/neighbor
// selection, underline/plain. All glyph origins agree within 0.000031pt;
// only the eight underline strokes differed. The plain pages and stroke-only
// corrected diagnostics were pixel-exact at 144, 288 and 576dpi.
for (const sample of metrics.filter(sample => sample.font === "Courier New" && sample.size === 18)) {
  for (const neighbors of [false, true]) for (const enabled of [false, true])
    it(`matches recorded Courier draw origins: ${sample.face} ${neighbors ? "neighbors" : "whole"} ${enabled ? "underline" : "plain"}`, async () => {
      const text = neighbors ? 'Before<text:span text:style-name="T1">Test</text:span>After' : '<text:span text:style-name="T1">Test</text:span>';
      const page = await convert(document(sample, "neighbors", enabled, text));
      const expected = neighbors ? "BeforeTestAfter" : "Test";
      assert.equal(page.glyphs.map(g => g.unicode).join(""), expected);
      for (const [index, glyph] of page.glyphs.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - (54.1 + index * 10.8)) < 0.0001);
        assert.ok(Math.abs(glyph.baselineY - 723) < 0.0001);
        assert.equal(glyph.fontSize, 18);
        assert.equal(glyph.fontName, "LiberationMono" + (sample.face === "regular" ? "" : sample.face === "bolditalic" ? "-BoldItalic" : sample.face === "bold" ? "-Bold" : "-Italic"));
        assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      }
      assert.equal(page.paths.length, enabled ? 1 : 0);
      if (enabled) {
        const path = page.paths[0]!, [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        assert.ok(Math.abs(start.x - (neighbors ? 118.9 : 54.1)) < 0.0001, "recorded device origin");
        assert.ok(Math.abs(end.x - (neighbors ? 162.1 : 97.3)) < 0.0001, "recorded endpoint");
        assert.ok(Math.abs(start.y - 720.2) < 0.0001);
        assert.equal(start.y, end.y);
        assert.equal(path.strokeWidth, 1.3);
        assert.deepEqual(path.strokeColor, page.glyphs[0]!.color);
      }
    });
}

for (const sample of metrics.filter(sample => sample.font === "Courier New" && sample.size === 12.5))
  for (const mode of ["inherited", "span", "neighbors"]) for (const margin of ["0.75in", "1.125in"])
    it(`derives fractional Courier underline origin from ${mode} text at ${margin}: ${sample.face}`, async () => {
      const text = mode === "neighbors" ? 'Before<text:span text:style-name="T1">Test</text:span>After' : "Test";
      const actual = await convert(document(sample, mode, true, text, margin));
      const plain = await convert(document(sample, mode, false, text, margin));
      const appearance = (page: typeof actual) => page.glyphs.map(g => ({...g, matrix: g.matrix.map(value => Math.round(value * 1e9) / 1e9)}));
      assert.deepEqual(appearance(actual), appearance(plain));
      assert.equal(plain.paths.length, 0);
      assert.equal(actual.paths.length, 1);
      const path = actual.paths[0]!, [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const selected = actual.glyphs.slice(mode === "neighbors" ? 6 : 0, mode === "neighbors" ? 10 : 4);
      assert.equal(selected.map(g => g.unicode).join(""), "Test");
      assert.ok(Math.abs(start.x - selected[0]!.matrix[4]) < 0.0001);
      assert.ok(Math.abs(end.x - start.x - selected.reduce((sum, g) => sum + g.advanceWidth, 0)) < 0.0001);
      assert.ok(Math.abs(selected[0]!.baselineY - start.y - sample.offset) < 0.0001);
      assert.equal(path.strokeWidth, sample.width);
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeColor, selected[0]!.color);
    });

for (const sample of [metrics.find(sample => sample.font === "Courier New" && sample.size === 18 && sample.face === "regular")!,
  deviceMetrics.find(sample => sample.font === "Times New Roman" && sample.size === 18.25 && sample.face === "regular")!])
for (const failure of ["none", "input limit", "output limit", "cancel publication"] as const)
  it(`keeps ${sample.font} ${sample.size}pt underline I/O bounded and output atomic: ${failure}`, async () => {
    const input = document(sample, "neighbors", true, 'Before<text:span text:style-name="T1">Test</text:span>After');
    const fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
      const read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
      let reads = 0, published = 0;
      fs.read = async (...args) => {assert.ok(args[3] <= 16384); reads++; return read(...args);};
      fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {
          assert.ok(bytes.length <= 16384); published++;
          if (failure === "cancel publication") controller.abort(stopped);
          yield bytes;
        }
      })(), options);
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "none") {
        assert.equal((await run()).exitCode, 0);
        assert.ok(reads > 0 && published > 0);
      } else await assert.rejects(run, error => failure === "cancel publication" ? error === stopped : error instanceof Error && error.message.toLowerCase().includes("limit"));
      fs.read = read;
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally {await fs.destroy();}
  });

for (const face of ["regular", "bold", "italic", "bolditalic"]) for (const size of [12.5, 18.25])
it(`completes fractional Times ${face} ${size}pt nested underline selections`, async () => {
  const sample = {...metrics.find(sample => sample.font === "Times New Roman" && sample.face === face)!, size};
  const flat = 'Before<text:span text:style-name="T1">Te</text:span>s<text:span text:style-name="T1">t</text:span>After';
  const nested = 'Before<text:span text:style-name="T1">Te<text:span text:style-name="T2">s<text:span text:style-name="T1">t</text:span></text:span></text:span>After';
  const actual = await convert(document(sample, "neighbors", true, nested));
  assert.deepEqual(actual, await convert(document(sample, "neighbors", true, flat)), "nested on/off selections have the same effective boundaries");
  assert.equal(actual.paths.length, 2);
  for (const [index, path] of actual.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - actual.glyphs[index === 0 ? 6 : 9]!.matrix[4]) < 0.0001, "nested selection uses its completed device origin");
    const width = end.x - start.x;
    assert.ok(Math.abs(width * 10 - Math.round(width * 10)) < 0.0001, "nested selection has an integer 720dpi span");
  }
  // An explicit none span retains its own attribute boundary. Use only empty
  // automatic spans for the flat control of enabled-underline geometry.
  const plain = await convert(document(sample, "neighbors", false, nested.replaceAll('text:style-name="T2"', 'text:style-name="T1"')));
  // Writer advances by each completed SwTwips width, including when underline
  // is reset inside an outer selection. Glyphs within a portion stay fractional.
  for (const index of [6, 8, 9, 10]) {
    const twips = (actual.glyphs[index]!.matrix[4] - actual.glyphs[0]!.matrix[4]) * 20;
    assert.ok(Math.abs(twips - Math.round(twips)) < 0.0001, `boundary ${index} completes on the twip grid`);
  }
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
  for (const [index, glyph] of actual.glyphs.entries()) {
    const control = plain.glyphs[index]!;
    assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 0.0001);
    assert.equal(glyph.baselineY, control.baselineY);
    assert.equal(glyph.fontName, control.fontName);
    assert.equal(glyph.fontSize, control.fontSize);
    assert.equal(glyph.fontSize, Math.round(size * 10) / 10);
    assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
    });
    assert.equal(strokes.length, Number([6, 7, 9].includes(index)), `only selected glyph ${index} is underlined`);
  }
  assert.equal(plain.paths.length, 0);
  const unsplit = await convert(document(sample, "neighbors", false, "BeforeTestAfter"));
  assert.equal(plain.glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
  for (const [index, glyph] of plain.glyphs.entries()) {
    const control = unsplit.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 0.0001);
    assert.equal(glyph.baselineY, control.baselineY);
    assert.equal(glyph.fontName, control.fontName);
    assert.equal(glyph.fontSize, control.fontSize);
    assert.deepEqual(glyph.color, control.color);
    assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 0.0001);
  }
});

// Actual @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Recorded stroke bounds, independent of neighboring glyph completion. The
// four whole-word controls already had exact glyphs before the stroke fix.
const timesStrokes = [
  {face: "regular", whole: [54.099998, 85], neighbors: [103.050003, 133.949997]},
  {face: "bold", whole: [54.099998, 87], neighbors: [105.050003, 137.950012]},
  {face: "italic", whole: [54.099998, 84.099998], neighbors: [102.099998, 132.100006]},
  {face: "bolditalic", whole: [54.099998, 85], neighbors: [104.099998, 135]}
];
for (const recorded of timesStrokes) for (const mode of ["whole", "neighbors"] as const)
it(`matches recorded Times underline bounds: ${recorded.face} ${mode}`, async () => {
  const sample = metrics.find(sample => sample.font === "Times New Roman" && sample.size === 18 && sample.face === recorded.face)!;
  const text = mode === "whole" ? "Test" : 'Before<text:span text:style-name="T1">Test</text:span>After';
  const actual = await convert(document(sample, mode === "whole" ? "paragraph" : mode, true, text));
  const plain = await convert(document(sample, mode === "whole" ? "paragraph" : mode, false, text));
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.paths.length, 1);
  if (mode === "whole") assert.deepEqual(actual.glyphs, plain.glyphs);
  const path = actual.paths[0]!, [start, end] = path.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  for (const [index, x] of [start.x, end.x].entries())
    assert.ok(Math.abs(x - recorded[mode][index]!) < 0.0001, `recorded ${mode} stroke: ${x}, expected ${recorded[mode][index]}`);
  assert.ok(Math.abs(start.y - (792 - 72.79998779296875)) < 0.0001);
  assert.equal(start.y, end.y);
  assert.equal(path.strokeWidth, 1);
  assert.deepEqual(path.strokeColor, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
  for (const [index, glyph] of actual.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    assert.equal(start.x < middle && end.x > middle, mode === "whole" || index >= 6 && index < 10);
  }
});

// Independent hmtx sums (2048 UPEM): Test = 3526/3754/3414/3526,
// space = 512. At 12.5pt their two-word 720dpi spans are as follows.
for (const [face, width] of [["regular", 46.1], ["bold", 48.9], ["italic", 44.8], ["bolditalic", 46.1]] as const)
it(`accumulates fractional Times ${face} stroke width across words and equivalent nested spans`, async () => {
  const sample = metrics.find(sample => sample.font === "Times New Roman" && sample.size === 12.5 && sample.face === face)!;
  const actual = await convert(document(sample, "inherited", true, "Test Test"));
  const nested = await convert(document(sample, "inherited", true, '<text:span text:style-name="T1">Te<text:span text:style-name="T1">st Test</text:span></text:span>'));
  const plain = await convert(document(sample, "inherited", false, "Test Test"));
  const appearance = (page: typeof actual) => page.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color,
    matrix: g.matrix.map(value => Math.round(value * 1e9) / 1e9), advance: Math.round(g.advanceWidth * 1e9) / 1e9}));
  assert.deepEqual(appearance(nested), appearance(actual));
  assert.deepEqual(nested.paths, actual.paths);
  assert.deepEqual(appearance(actual), appearance(plain));
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.paths.length, 1);
  const [start, end] = actual.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - actual.glyphs[0]!.matrix[4]) < 0.0001);
  assert.ok(Math.abs(end.x - start.x - width) < 0.0001, `physical span ${end.x - start.x}, expected ${width}`);
});

for (const route of ["file", "async"] as const) it(`preserves recorded Times horizontal bounds through ${route}`, async () => {
  const sample = metrics.find(sample => sample.font === "Times New Roman" && sample.size === 18 && sample.face === "bolditalic")!;
  const actual = await convert(document(sample), route);
  assert.deepEqual(actual, await convert(document(sample)));
  const [start, end] = actual.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - 54.099998474121094) < 0.0001);
  assert.ok(Math.abs(end.x - 85) < 0.0001);
});
