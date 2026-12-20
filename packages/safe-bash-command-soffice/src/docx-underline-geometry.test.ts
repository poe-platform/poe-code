import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
async function convert(body: string, route: "command" | "file" | "async" | "sync" = "command") {
  // Explicit run defaults select ordinary unkerned layout, as in the recorded documents.
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>')
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const files = new Map([["/input.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual(files.get("/input.docx"), original);
  return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 24.8.8.0.0 vector geometry, relative to each
// output's baseline. PDF stroke widths and relative offsets have 0.1pt precision.
const reference = [
  ["Arial", 12, 1.3, 0.6], ["Arial", 24, 2.6, 1.3],
  ["Courier New", 12, 1.9, 0.8], ["Courier New", 24, 3.7, 1.7],
  ["Times New Roman", 12, 1.4, 0.7], ["Times New Roman", 24, 2.7, 1.3]
] as const;
for (const shaped of [false, true]) for (const [family, size, offset, width] of reference)
it(`matches single underline geometry for ${family} ${size}pt (shaped=${shaped})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>`;
  const body = (underline: boolean) => `<w:p>${shaped ? '<w:pPr><w:bidi/></w:pPr>' : ""}${run("HiMm0123", properties + (underline ? '<w:u w:val="single"/>' : ""))}</w:p>`;
  const actual = await convert(body(true)), plain = await convert(body(false));
  assert.equal(plain.paths.length, 0);
  assert.deepEqual(actual.glyphs, plain.glyphs, "underline must preserve text, font, size and placement");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "HiMm0123");
  assert.ok(actual.paths.length > 0);
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(actual.glyphs[0]!.baselineY - start.y - offset) < 0.001, `offset ${actual.glyphs[0]!.baselineY - start.y}, expected ${offset}`);
    assert.equal(path.strokeWidth, width);
  }
});

for (const shaped of [false, true]) it(`keeps selected-face single underlines scoped through wrapping and scripts (shaped=${shaped})`, async () => {
  const properties = '<w:rFonts w:ascii="Calibri"/><w:sz w:val="48"/><w:color w:val="0000FF"/>';
  const paragraph = (underline: boolean) => `<w:p>${shaped ? '<w:pPr><w:bidi/></w:pPr>' : ""}${run("plain ", properties)}${[
    ["X ".repeat(36), ""], ["Y", "<w:b/>"], ["Z", "<w:i/>"], ["B", "<w:b/><w:i/>"],
    ["U", '<w:vertAlign w:val="superscript"/>'], ["D", '<w:vertAlign w:val="subscript"/>']
  ].map(([text, style]) => run(text!, properties + style + (underline ? '<w:u w:val="single" w:color="FF0000"/>' : ""))).join("")}${run(" end", properties)}</w:p>`;
  const actual = await convert(paragraph(true)), plain = await convert(paragraph(false));
  // Matbee LibreOffice WASM 2.7.2 (24.8.8.0.0), with this exact XML:
  // underline moves the first shaped X from 134.012 to 134.05 and the
  // ordinary first X from 125.212 to 125.25. All 23 Xs on that line move
  // together; their spacing, the prefix and the wrapped
  // continuation stay unchanged. This checks that relationship, not parity
  // with the reference's absolute portion origin or script metrics.
  const firstX = plain.glyphs.findIndex(g => g.unicode === "X");
  assert.ok(firstX > 0);
  const layout = (display: typeof actual) => display.glyphs.map((g, index) => ({
    text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color,
    matrix: g.matrix.map((n, component) => Math.round((
      component === 4 && index >= firstX && g.baselineY === display.glyphs[firstX]!.baselineY
        ? n - display.glyphs[firstX]!.matrix[4] : n
    ) * 1e6) / 1e6)
  }));
  assert.deepEqual(layout(actual), layout(plain));
  // Ordinary Carlito completes the same prefix on the twip grid.
  if (!shaped) assert.ok(Math.abs(actual.glyphs[firstX]!.matrix[4] - plain.glyphs[firstX]!.matrix[4] - 0.038) < 0.000001);
  if (shaped) {
    for (const display of [actual, plain]) {
      const xs = display.glyphs.filter(g => g.unicode === "X");
      assert.equal(xs.length, 36);
      assert.equal(xs.filter(g => g.baselineY === xs[0]!.baselineY).length, 23);
      assert.equal(xs.filter(g => g.baselineY === xs[23]!.baselineY).length, 13);
      assert.ok(xs[23]!.baselineY < xs[0]!.baselineY, "the remaining Xs wrap to the next line");
    }
    assert.ok(actual.glyphs[firstX]!.matrix[4] > plain.glyphs[firstX]!.matrix[4], "underline starts a new formatting portion");
    assert.ok(actual.glyphs[firstX]!.matrix[4] < plain.glyphs[firstX + 1]!.matrix[4], "the portion shift stays before the following space");
  }
  assert.equal(plain.paths.length, 0);
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2);
  // Carlito uses post metrics rather than the Liberation fallback. Its four
  // faces share top=-103 and thickness=194 at 2048 units per em;
  // Writer scales 24pt scripts to 13.9pt before rounding the underline metrics.
  const expected = {X: [2.4, 2.3], Y: [2.4, 2.3], Z: [2.4, 2.3], B: [2.4, 2.3], U: [1.4, 1.4], D: [1.4, 1.4]};
  for (const glyph of actual.glyphs) {
    if (glyph.unicode === " ") continue;
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lines = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && start.y < glyph.baselineY && start.y > glyph.baselineY - glyph.fontSize / 4;
    });
    const geometry = expected[glyph.unicode as keyof typeof expected];
    assert.equal(lines.length, geometry ? 1 : 0, glyph.unicode);
    if (!geometry) continue;
    const path = lines[0]!, start = path.segments[0]!;
    assert.ok(start.kind === "move");
    assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    assert.ok(Math.abs(glyph.baselineY - start.y - geometry[0]!) < 0.001, `${glyph.unicode} offset ${glyph.baselineY - start.y}`);
    assert.equal(path.strokeWidth, geometry[1], glyph.unicode);
  }
});

for (const route of ["command", "sync"] as const)
for (const [family, size, offset, width] of reference)
for (const margin of [72, 90]) for (const underline of ["single", "dotted"])
it(`aligns ordinary ${family} ${size}pt ${underline} with its painted origin at ${margin}pt (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>`;
  const body = (decoration: string) => `<w:p>${run("xxxx", properties + decoration)}</w:p><w:sectPr><w:pgMar w:left="${margin * 20}"/></w:sectPr>`;
  const actual = await convert(body(`<w:u w:val="${underline}"/>`), route), plain = await convert(body(""), route);
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.equal(plain.paths.length, 0);
  const path = actual.paths[0]!, start = path.segments[0]!;
  assert.ok(start.kind === "move");
  assert.ok(Math.abs(start.x - actual.glyphs[0]!.matrix[4]) < 0.000001, `underline ${start.x}, text ${actual.glyphs[0]!.matrix[4]}`);
  assert.ok(Math.abs(actual.glyphs[0]!.baselineY - start.y - offset) < 0.000001);
  assert.equal(path.strokeWidth, width);
  assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, actual.glyphs[0]!.matrix[4], actual.glyphs[0]!.baselineY], "paint relative to the text baseline to preserve raster rounding");
  assert.deepEqual(path.dashArray ?? [], underline === "dotted" ? [width] : []);
});

for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`preserves the common underline origin across ${family} color boundaries`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="24"/><w:u w:val="single"/>`;
  const actual = await convert(`<w:p>${run("xxxx", properties)}${run("xx", properties + '<w:color w:val="FF0000"/>')}</w:p><w:sectPr><w:pgMar w:left="1800"/></w:sectPr>`);
  const start = actual.paths[0]!.segments[0]!;
  assert.ok(start.kind === "move");
  assert.equal(start.x, 90);
  assert.equal(actual.glyphs[0]!.matrix[4], 90.1);
});

for (const route of ["file", "async", "sync"] as const)
for (const underline of ["single", "dotted"])
it(`aligns the ordinary ${underline} origin through the ${route} route`, async () => {
  const actual = await convert(`<w:p>${run("xxxx", '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:u w:val="' + underline + '"/>')}</w:p>`, route);
  const start = actual.paths[0]!.segments[0]!;
  assert.ok(start.kind === "move");
  assert.equal(start.x, actual.glyphs[0]!.matrix[4]);
});

// Integer PDF-device spans recorded from LibreOffice WASM 2.7.2. These
// deliberately differ from PDF glyph advances in both rounding directions.
for (const route of ["command", "sync"] as const)
for (const [family, widths] of [
  ["Arial", [10.6, 33.3, 69.9]],
  ["Times New Roman", [13.3, 30, 65.3]],
  ["Courier New", [28.8, 36, 50.4]]
] as const) for (const [index, text] of ["iiii", "nnnnn", "mmmmmmm"].entries())
it(`uses the device underline width for ${family} ${text} (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>`;
  const body = (underline: string) => `<w:p>${run(text, properties + `<w:u w:val="${underline}"/>`)}</w:p>`;
  const plain = await convert(body("none"), route);
  assert.equal(plain.paths.length, 0);
  for (const underline of ["single", "dotted", "double", "words", "dash"]) {
    const actual = await convert(body(underline), route);
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), text);
    assert.equal(actual.paths.length, underline === "double" ? 2 : 1);
    for (const path of actual.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - widths[index]!) < 1e-6, `${underline}: ${end.x - start.x} != ${widths[index]}`);
      assert.equal(start.x, actual.glyphs[0]!.matrix[4]);
      assert.deepEqual(path.dashArray ?? [], underline === "dotted" ? [path.strokeWidth] : underline === "dash" ? [4 * path.strokeWidth!, 2 * path.strokeWidth!] : []);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
  }
});

for (const route of ["file", "async", "sync"] as const)
for (const [text, size, width] of [["iiii", 12, 10.6], [" ", 12, 3.3], [" ", 24, 6.6]] as const)
it(`retains integer underline spans for ${JSON.stringify(text)} ${size}pt (${route})`, async () => {
  for (const underline of ["single", "dotted"]) {
    const body = `<w:p>${run(text, `<w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/><w:u w:val="${underline}"/>`)}</w:p>`;
    const actual = await convert(body, route);
    const [start, end] = actual.paths[0]!.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - width) < 1e-6, `${underline}: ${end.x - start.x} != ${width}`);
    const retained = await convert(body);
    assert.deepEqual(actual.paths, retained.paths);
    const glyphs = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 1e8) / 1e8)}));
    assert.deepEqual(glyphs(actual), glyphs(retained));
  }
});

// The remaining uniform underline kinds share the text paint origin in
// recorded Matbee LibreOffice WASM 2.7.2 output, including both wave strokes.
const remainingUnderlines = ["double", "words", "dash", "dashLong", "dotDash", "dotDotDash", "wave", "wavyDouble", "thick", "dottedHeavy", "dashedHeavy", "dashLongHeavy", "dashDotHeavy", "dashDotDotHeavy", "wavyHeavy"];
for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const margin of [72, 90])
it(`aligns every uniform ${family} underline with its text paint frame at ${margin}pt (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>`;
  const body = (kind: string) => `<w:p>${run("xxxx", properties + `<w:u w:val="${kind}"/>`)}</w:p><w:sectPr><w:pgMar w:left="${margin * 20}"/></w:sectPr>`;
  const plain = await convert(body("none"), route);
  assert.equal(plain.paths.length, 0);
  for (const kind of remainingUnderlines) {
    const actual = await convert(body(kind), route);
    assert.deepEqual(actual.glyphs, plain.glyphs, kind);
    assert.ok(actual.paths.length > 0, kind);
    for (const path of actual.paths) {
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      assert.ok(actual.glyphs.some(glyph => Math.abs(glyph.matrix[4] - start.x) < 1e-6), `${kind} origin ${start.x}`);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, actual.glyphs[0]!.baselineY], `${kind} uses the text baseline, including curve coordinates`);
    }
  }
});

for (const route of ["file", "async"] as const)
it(`aligns straight, patterned and wave underline origins through ${route}`, async () => {
  for (const kind of ["double", "words", "dash", "wave"]) {
    const body = `<w:p>${run("xxxx", `<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:u w:val="${kind}"/>`)}</w:p>`;
    const actual = await convert(body, route);
    assert.ok(actual.paths.length > 0, kind);
    for (const path of actual.paths) {
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      assert.equal(start.x, actual.glyphs[0]!.matrix[4], kind);
    }
  }
});

for (const kind of ["double", "words", "dash", "wave"])
it(`keeps the mixed ${kind} underline at the common layout origin`, async () => {
  const properties = `<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:u w:val="${kind}"/>`;
  const actual = await convert(`<w:p>${run("xxxx", properties)}${run("xx", properties + '<w:color w:val="FF0000"/>')}</w:p>`);
  const start = actual.paths[0]!.segments[0]!;
  assert.ok(start.kind === "move");
  assert.equal(start.x, actual.glyphs[0]!.matrix[4] - 0.1);
});

for (const route of ["file", "async"] as const)
it(`retains double, word-only and dashed device widths through ${route}`, async () => {
  for (const kind of ["double", "words", "dash"]) {
    const body = `<w:p>${run("iiii", `<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:u w:val="${kind}" w:color="FF0000"/>`)}</w:p>`;
    const actual = await convert(body, route), retained = await convert(body);
    assert.deepEqual(actual.paths, retained.paths);
    for (const path of actual.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - 10.6) < 1e-6, kind);
      assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    }
  }
});

// Isolated single-underline origins recorded from Matbee LibreOffice WASM 2.7.2.
// Plain portions end the common underline selection, including without a space.
for (const route of ["command", "sync"] as const)
for (const [family, width] of [["Arial", 24], ["Times New Roman", 24], ["Courier New", 28.8]] as const)
for (const segments of [
  [["xxxx", true], [" ", false], ["xxxx", true]],
  [["xxxx ", false], ["xxxx", true]],
  [["xxxx", true], [" xxxx", false]],
  [["xxxx", false], ["xxxx", true]],
  [["xxxx", true], ["xxxx", false]],
  [["xxxx", false], ["xx", true], ["xx", true], ["xxxx", false]]
] as const)
it(`aligns isolated ${family} single underlines in ${JSON.stringify(segments)} (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>`;
  const body = (underlined: boolean) => `<w:p>${segments.map(([text, on]) => run(text, properties + `<w:u w:val="${on && underlined ? "single" : "none"}"/>`)).join("")}</w:p>`;
  const actual = await convert(body(true), route), plain = await convert(body(false), route);
  const glyphs = (display: typeof actual) => display.glyphs.map(glyph => ({text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color}));
  assert.deepEqual(glyphs(actual), glyphs(plain), "decorations preserve glyphs, fonts, sizes and colors");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), segments.map(([text]) => text).join(""));
  assert.equal(plain.paths.length, 0);
  const starts: number[] = [];
  let position = 0, previous = false;
  for (const [text, on] of segments) {
    if (on && !previous) starts.push(position);
    position += text.length;
    previous = on;
  }
  assert.equal(actual.paths.length, starts.length, "plain boundaries stay open, equivalent runs join");
  for (const [index, path] of actual.paths.entries()) {
    const [start, end] = path.segments, glyph = actual.glyphs[starts[index]!]!;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - glyph.matrix[4]) < 1e-6, `underline ${start.x}, text ${glyph.matrix[4]}`);
    assert.ok(Math.abs(end.x - start.x - width) < 1e-6, "the existing span length is preserved");
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, glyph.baselineY]);
  }
});

for (const route of ["file", "async"] as const)
it(`aligns an isolated single underline through ${route}`, async () => {
  const properties = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>';
  const actual = await convert(`<w:p>${run("xxxx", properties + '<w:u w:val="none"/>')}${run("xxxx", properties + '<w:u w:val="single"/>')}</w:p>`, route);
  const start = actual.paths[0]!.segments[0]!;
  assert.ok(start.kind === "move");
  assert.equal(start.x, actual.glyphs[4]!.matrix[4]);
});

for (const route of ["command", "sync"] as const)
for (const color of ['<w:color w:val="FF0000"/>', '<w:u w:val="single" w:color="FF0000"/>'])
it(`keeps common and isolated underline origins independent across ${color} (${route})`, async () => {
  const properties = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>';
  const single = properties + '<w:u w:val="single"/>', plain = properties + '<w:u w:val="none"/>';
  const actual = await convert(`<w:p>${run("xxxx", single)}${run("xxxx", properties + (color.startsWith("<w:u") ? color : '<w:u w:val="single"/>' + color))}${run(" ", plain)}${run("xxxx", single)}${run(" ", plain)}${run("xxxx", single)}${run("xxxx", properties + (color.startsWith("<w:u") ? color : '<w:u w:val="single"/>' + color))}</w:p>`, route);
  assert.equal(actual.paths.length, 5);
  for (const [index, glyphIndex] of [0, 4, 9, 14, 18].entries()) {
    const path = actual.paths[index]!, start = path.segments[0]!;
    assert.ok(start.kind === "move");
    assert.ok(Math.abs(start.x - actual.glyphs[glyphIndex]!.matrix[4] + (index === 2 ? 0 : 0.1)) < 1e-6);
  }
});

// Common and uniform portion spans recorded from Matbee LibreOffice WASM 2.7.2.
// Common spans round the complete formatting portion before device conversion.
for (const route of ["command", "sync"] as const)
for (const [family, segments, widths, offset, thickness, uniformWidth] of [
  ["Arial", ["iiii ", "nnnnn"], [14, 33.3], 1.3, 0.6, 47.3],
  ["Arial", ["mmmmmmm ", "iiii"], [73.3, 10.6], 1.3, 0.6, 83.9],
  ["Arial", ["Visible ", "text"], [38.7, 19.3], 1.3, 0.6, 58],
  ["Arial", ["xxxx ", "xxxx"], [27.3, 24], 1.3, 0.6, 51.3],
  ["Times New Roman", ["iiii ", "nnnnn"], [16.3, 30], 1.4, 0.7, 46.3],
  ["Times New Roman", ["mmmmmmm ", "iiii"], [68.3, 13.3], 1.4, 0.7, 81.6],
  ["Times New Roman", ["Visible ", "text"], [37.6, 18], 1.4, 0.7, 55.6],
  ["Times New Roman", ["xxxx ", "xxxx"], [27, 24], 1.4, 0.7, 51],
  ["Courier New", ["iiii ", "nnnnn"], [36, 36], 1.9, 0.8, 72],
  ["Courier New", ["mmmmmmm ", "iiii"], [57.6, 28.8], 1.9, 0.8, 86.4],
  ["Courier New", ["Visible ", "text"], [57.6, 28.8], 1.9, 0.8, 86.4],
  ["Courier New", ["xxxx ", "xxxx"], [36, 28.8], 1.9, 0.8, 64.8]
] as const) for (const boundary of ["text", "underline", "uniform"] as const)
it(`frames common ${family} ${JSON.stringify(segments)} underlines across ${boundary} color (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>`;
  const body = (underlined: boolean, colorBoundary: string = boundary) => `<w:p>${segments.map((text, index) => run(text, properties
    + `<w:u w:val="${underlined ? "single" : "none"}"${index && colorBoundary === "underline" ? ' w:color="CC0000"' : ""}/>`
    + (index && colorBoundary === "text" ? '<w:color w:val="CC0000"/>' : ""))).join("")}</w:p>`;
  // Removing underline color also removes that formatting boundary. Retain it
  // with text color in the plain control and compare the glyph paint separately.
  const actual = await convert(body(true), route), plain = await convert(body(false, boundary === "underline" ? "text" : boundary), route);
  for (const [index, glyph] of actual.glyphs.entries()) {
    const control = plain.glyphs[index]!;
    assert.ok(glyph.outline);
    assert.deepEqual(glyph, {...control, color: glyph.color, outline: glyph.outline.fillColor ? {...control.outline, fillColor: glyph.outline.fillColor} : control.outline}, "decoration leaves every selectable glyph unchanged");
    assert.deepEqual(glyph.color, {r: boundary === "text" && index >= segments[0].length ? 0.8 : 0, g: 0, b: 0});
  }
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), segments.join(""));
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.paths.length, boundary === "uniform" ? 1 : 2, "each color keeps its own stroke");
  for (const [index, path] of actual.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    const baseline = actual.glyphs[0]!.baselineY;
    const glyph = actual.glyphs[index ? segments[0].length : 0]!;
    assert.ok(Math.abs(start.x - glyph.matrix[4] + (boundary === "uniform" ? 0 : 0.1)) < 1e-6, "preserve the logical common origin and uniform text-paint origin");
    const width = boundary === "uniform" ? uniformWidth : widths[index]!;
    assert.ok(Math.abs(end.x - start.x - width) < 1e-9, `span ${end.x - start.x}, expected ${width}`);
    assert.equal(start.y, baseline - offset);
    assert.equal(end.y, start.y);
    assert.equal(path.strokeWidth, thickness);
    assert.deepEqual(path.strokeColor, {r: index ? 0.8 : 0, g: 0, b: 0});
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, baseline]);
  }
});

for (const route of ["file", "async"] as const)
it(`measures a common underline through ${route}`, async () => {
  const properties = '<w:rFonts w:ascii="Times New Roman"/><w:sz w:val="24"/><w:u w:val="single"/>';
  const actual = await convert(`<w:p>${run("Visible ", properties)}${run("text", properties + '<w:color w:val="CC0000"/>')}</w:p>`, route);
  assert.equal(actual.paths.length, 2);
  for (const [index, path] of actual.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - [37.6, 18][index]!) < 1e-9);
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, actual.glyphs[0]!.baselineY]);
  }
});

for (const route of ["command", "sync"] as const)
it(`measures a whole common portion across equivalent XML splits (${route})`, async () => {
  const properties = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:u w:val="single"/>';
  const suffix = run("text", properties + '<w:color w:val="CC0000"/>');
  const whole = await convert(`<w:p>${run("Visible ", properties)}${suffix}</w:p>`, route);
  const split = await convert(`<w:p>${["Vis", "ible", " "].map(text => run(text, properties)).join("")}${suffix}</w:p>`, route);
  assert.deepEqual(split.paths, whole.paths);
  assert.deepEqual(split.glyphs, whole.glyphs);
  const [start, end] = split.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(end.x - start.x - 38.7) < 1e-9);
});

// Recorded isolated portion widths from Matbee LibreOffice WASM 2.7.2.
// Unlike common underlines, these truncate the font-layout width directly.
for (const route of ["command", "sync"] as const)
for (const [family, widths] of [
  ["Arial", [10.6, 33.3, 69.9]],
  ["Times New Roman", [13.3, 30, 65.3]],
  ["Courier New", [28.8, 36, 50.4]]
] as const) for (const [index, text] of ["iiii", "nnnnn", "mmmmmmm"].entries())
it(`uses isolated device widths for ${family} ${text} (${route})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>`;
  for (const segments of [
    [["plain ", false], [text, true]],
    [[text, true], [" plain", false]],
    [[text, true], [" ", false], [text, true]],
    [["plain", false], [text.slice(0, 1), true], [text.slice(1), true], ["plain", false]]
  ] as const) {
    const body = `<w:p>${segments.map(([value, on]) => run(value, properties + `<w:u w:val="${on ? "single" : "none"}"/>`)).join("")}</w:p>`;
    const actual = await convert(body, route);
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), segments.map(([value]) => value).join(""));
    const starts: number[] = [];
    let position = 0, previous = false;
    for (const [value, on] of segments) {
      if (on && !previous) starts.push(position);
      position += value.length;
      previous = on;
    }
    assert.equal(actual.paths.length, starts.length, "plain gaps stay open; equivalent runs join before truncation");
    for (const [pathIndex, path] of actual.paths.entries()) {
      const [start, end] = path.segments, glyph = actual.glyphs[starts[pathIndex]!]!;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(end.x - start.x - widths[index]!) < 1e-6, `${JSON.stringify(segments)}: ${end.x - start.x} != ${widths[index]}`);
      assert.ok(Math.abs(start.x - glyph.matrix[4]) < 1e-6);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, glyph.baselineY]);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
  }
});

for (const route of ["file", "async"] as const)
it(`preserves isolated device widths through ${route}`, async () => {
  const properties = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>';
  const body = `<w:p>${run("plain ", properties + '<w:u w:val="none"/>')}${run("iiii", properties + '<w:u w:val="single"/>')}</w:p>`;
  const actual = await convert(body, route), command = await convert(body);
  assert.deepEqual(actual.paths, command.paths);
  const [start, end] = actual.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(end.x - start.x - 10.6) < 1e-6);
});
