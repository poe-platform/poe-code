import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import bottomSamples from "./fixtures/html-bottom-border.json" with {type: "json"};
import bottomPaddingSamples from "./fixtures/html-bottom-padding.json" with {type: "json"};
import topSamples from "./fixtures/html-top-border.json" with {type: "json"};
import topPaddingSamples from "./fixtures/html-top-padding.json" with {type: "json"};
import leftSamples from "./fixtures/html-left-border.json" with {type: "json"};
import leftPaddingSamples from "./fixtures/html-left-padding.json" with {type: "json"};
import rightPaddingSamples from "./fixtures/html-right-padding.json" with {type: "json"};
import rightSamples from "./fixtures/html-right-border.json" with {type: "json"};

const samples = [...bottomSamples, ...bottomPaddingSamples, ...topSamples, ...topPaddingSamples, ...leftSamples, ...leftPaddingSamples, ...rightSamples, ...rightPaddingSamples];

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with Liberation Mono.
// Float32 reference coordinates rounded to 0.001pt; glyph advance is 7.2pt.
// Direct PDFs and ODT rereads had identical rasters at 72 and 144 DPI.
for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of route === "sync" ? samples : samples.filter(value => value.name.endsWith("-red2") || value.name === "bottom-four" || value.name === "top-four" || value.name === "left-four" || value.name === "right-four"))
test(`HTML paragraph border matches recorded Writer geometry: ${sample.name} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html), original = input.slice();
  const inputPath = route === "async" ? "/input.htm" : "/input.html", files = new Map([[inputPath, input]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", inputPath];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
  try {
    await writeFuseFile(fs, inputPath, input);
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get(inputPath), original);
    assert.deepEqual(await readFuseFile(fs, inputPath), original);
    if (route === "file" || route === "command") {
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [inputPath.slice(1), "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    }
    const pdf = PdfDocument.load(route === "file" || route === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs, paths, images} = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.deepEqual(images, []);
    assert.equal(paths.length, sample.borders.length);
    for (const [index, expected] of sample.borders.entries()) {
      const border = paths[index]!;
      assert.equal(border.strokeWidth, expected.width);
      assert.equal(border.fillColor, undefined);
      assert.deepEqual(border.dashArray ?? [], "dash" in expected ? expected.dash : []);
      assert.equal(border.dashPhase ?? 0, 0);
      assert.equal(border.lineCap ?? 0, 0);
      assert.deepEqual(border.strokeColor, {r: expected.color[0], g: expected.color[1], b: expected.color[2]});
      assert.deepEqual(border.segments, [
        {kind: "move", x: expected.rect[0], y: page.height - expected.rect[1]!},
        {kind: "line", x: expected.rect[2], y: page.height - expected.rect[3]!}
      ]);
    }
    const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.equal(lines.length, sample.lines.length);
    for (const [index, expected] of sample.lines.entries()) {
      const line = glyphs.filter(glyph => glyph.baselineY === lines[index]);
      // Writer retains the wrap separator in the text model; PDF glyph streams
      // may include that trailing space even when the reference omits its paint.
      assert.equal(line.map(glyph => glyph.unicode).join("").trimEnd(), expected.text);
      for (const [column, glyph] of line.entries()) {
        assert.deepEqual([glyph.fontName, glyph.fontSize, glyph.color], ["LiberationMono", 12, {r: 0, g: 0, b: 0}]);
        assert.ok(Math.abs(glyph.matrix[4] - expected.x - column * 7.2) < 0.000001);
        assert.ok(Math.abs(page.height - glyph.baselineY - expected.y) < 0.000001);
      }
    }
  } finally {await fs.destroy();}
});

test("HTML bottom borders retain declaration order, colors, removal and paragraph scope", () => {
  for (const [style, border] of [
    ["border-bottom:2pt solid #cc0000", {width: 2, color: "cc0000", space: 1.4}],
    ["BORDER-BOTTOM: /* comment */ #00c SOLID 1pt", {width: 1, color: "0000cc", space: 1.4}],
    ["border-bottom:1pt solid rgb(0,0,204)", {width: 1, color: "0000cc", space: 1.4}],
    ["border-bottom:2pt solid red;border-bottom:none", undefined],
    ["border-bottom:none;border-bottom:1pt solid blue", {width: 1, color: "0000ff", space: 1.4}],
    ["BORDER-BOTTOM: /* comment */ #00c DOTTED 1pt", {width: 1, color: "0000cc", space: 1.4, style: "dotted"}],
    ["border-bottom:2pt dotted red;border-bottom:none", undefined],
    ["border-bottom:2pt dotted red;border-bottom:0 dotted blue", undefined],
    ["border-bottom:2pt dotted red;border-bottom:1pt solid blue", {width: 1, color: "0000ff", space: 1.4}],
    ["BORDER-BOTTOM: /* comment */ #00c DASHED 1pt", {width: 1, color: "0000cc", space: 1.4, style: "dashed"}],
    ["border-bottom:2pt dashed red;border-bottom:none", undefined],
    ["border-bottom:2pt dashed red;border-bottom:0 dashed blue", undefined],
    ["border-bottom:none;border-bottom:1pt dashed blue", {width: 1, color: "0000ff", space: 1.4, style: "dashed"}],
    ["border-bottom:2pt dashed red;border-bottom:1pt solid blue", {width: 1, color: "0000ff", space: 1.4}],
    ["BORDER-BOTTOM: /* comment */ #00c DOUBLE 1pt", {width: 1, color: "0000cc", space: 1.4, style: "double"}],
    ["border-bottom:2pt double red;border-bottom:none", undefined],
    ["border-bottom:2pt double red;border-bottom:0 double blue", undefined],
    ["border-bottom:none;border-bottom:1pt double blue", {width: 1, color: "0000ff", space: 1.4, style: "double"}],
    ["border-bottom:2pt double red;border-bottom:1pt solid blue", {width: 1, color: "0000ff", space: 1.4}],
  ] as const) assert.deepEqual(parseHtmlBlocks(`<p style="${style}">Text</p>`)[0]!.bottomBorder, border, style);
  const blocks = parseHtmlBlocks('<p style="border-bottom:2pt solid red">A<span style="border-bottom:none">B</span></p><p>C</p><h1 style="border-bottom:2pt solid red">Heading</h1><p><span style="border-bottom:2pt solid red">D</span></p>');
  assert.deepEqual(blocks.map(block => block.bottomBorder?.width), [2, undefined, undefined, undefined]);
});

test("HTML bottom border clearance moves the final line to the next page when necessary", () => {
  for (const border of ["", "border-bottom:2pt solid #cc0000", "border-bottom:2pt dotted #cc0000", "border-bottom:2pt dashed #cc0000", "border-bottom:2pt double #cc0000"]) {
    const html = `<p style="font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:5pt;margin-bottom:0pt;widows:0;orphans:0;${border}">${Array(52).fill("Line").join("<br>")}</p>`;
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, border ? 2 : 1);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 0);
    assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.length, (border ? 51 : 52) * 4);
    if (border) {
      const {glyphs, paths} = pdf.getPage(1).evaluateDisplayList();
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Line");
      assert.equal(paths.length, border.includes("double") ? 2 : 1);
      const start = paths[0]!.segments[0]!;
      assert.equal(start.kind, "move");
      if (start.kind === "move") assert.ok(start.y + 1 < glyphs[0]!.baselineY);
    }
  }
});

test("HTML bottom padding uses the final named-side length only for a visible paragraph border", () => {
  const border = "border-bottom:2pt solid #cc0000";
  for (const [style, space] of [
    [`padding-bottom:4pt;${border}`, 4],
    [`${border};padding-bottom:4pt;${border}`, 4],
    [`${border};PADDING-BOTTOM: /* clearance */ 12PT`, 12],
    [`${border};padding-bottom:4pt;padding-bottom:0`, 1.4],
    ...["-1pt", "auto", "10%", "4pt 12pt", "1e100pt"].map(value => [`${border};padding-bottom:4pt;padding-bottom:${value}`, 4] as const),
    [`padding-bottom:4pt;${border};border-bottom:none`, undefined],
    [`${border};padding-bottom:4pt;border-bottom:0 solid red`, undefined],
    ["padding-bottom:4pt;border-top:2pt solid red", undefined],
  ] as const) {
    const block = parseHtmlBlocks(`<p style="${style}">Text</p>`)[0]!;
    assert.equal(block.bottomBorder?.space, space, style);
    if (block.paragraphBox) assert.equal(block.paragraphBox.padding.top, 1.4);
  }
});

test("HTML bottom padding participates in page overflow without moving earlier lines", () => {
  const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;widows:0;orphans:0;border-bottom:2pt solid #cc0000";
  for (const padding of ["", ";padding-bottom:12pt"]) {
    const html = `<p style="${style}${padding}">${Array(52).fill("Line").join("<br>")}</p>`;
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, padding ? 2 : 1);
    const first = pdf.getPage(0).evaluateDisplayList();
    assert.equal(first.glyphs.length, (padding ? 51 : 52) * 4);
    assert.equal(first.glyphs[0]!.baselineY, 792 - 38.75);
    assert.equal(first.paths.length, padding ? 0 : 1);
    if (padding) {
      const last = pdf.getPage(1).evaluateDisplayList();
      assert.equal(last.glyphs.map(glyph => glyph.unicode).join(""), "Line");
      assert.equal(last.paths.length, 1);
    }
  }
});

test("HTML top borders retain declaration order, colors, removal and paragraph scope", () => {
  for (const [style, border] of [
    ["border-top:2pt solid #cc0000", {width: 2, color: "cc0000"}],
    ["BORDER-TOP: /* comment */ #00c SOLID 1pt", {width: 1, color: "0000cc"}],
    ["border-top:1pt solid rgb(0,0,204)", {width: 1, color: "0000cc"}],
    ["border-top:2pt solid red;border-top:none", undefined],
    ["border-top:2pt solid red;border-top:0 solid blue", undefined],
    ["border-top:none;border-top:1pt solid blue", {width: 1, color: "0000ff"}],
  ] as const) {
    const block = parseHtmlBlocks(`<p style="${style}">Text</p>`)[0]!;
    assert.deepEqual(block.paragraphBox?.borders.top, border, style);
    assert.equal(block.paragraphBox?.padding.top, border ? 1.4 : undefined, style);
  }
  const blocks = parseHtmlBlocks('<p style="border-top:2pt solid red">A<span style="border-top:none">B</span></p><p>C</p><h1 style="border-top:2pt solid red">Heading</h1><p><span style="border-top:2pt solid red">D</span></p>');
  assert.deepEqual(blocks.map(block => block.paragraphBox?.borders.top?.width), [2, undefined, undefined, undefined]);
  const [block] = parseHtmlBlocks('<p style="border-bottom:2pt solid red;border-top:1pt solid blue;border-top:none">Text</p>');
  assert.deepEqual(block!.bottomBorder, {width: 2, color: "ff0000", space: 1.4});
  assert.equal(block!.paragraphBox, undefined);
});

test("HTML top padding uses the final named-side length only for a visible paragraph border", () => {
  const border = "border-top:2pt solid #cc0000";
  for (const [style, space] of [
    [`padding-top:4pt;${border}`, 4],
    [`${border};padding-top:4pt;${border}`, 4],
    [`${border};PADDING-TOP: /* clearance */ 12PT`, 12],
    [`${border};padding-top:4pt;padding-top:0`, 1.4],
    ...["-1pt", "auto", "10%", "4pt 12pt", "1e100pt"].map(value => [`${border};padding-top:4pt;padding-top:${value}`, 4] as const),
    [`padding-top:4pt;${border};border-top:none`, undefined],
    [`${border};padding-top:4pt;border-top:0 solid red`, undefined],
    ["padding-top:4pt;border-bottom:2pt solid red", undefined],
    ["padding-top:4pt;border-left:2pt solid red", undefined],
  ] as const) {
    const block = parseHtmlBlocks(`<p style="${style}">Text</p>`)[0]!;
    assert.equal(block.paragraphBox?.padding.top, space, style);
    if (block.bottomBorder) assert.equal(block.bottomBorder.space, 1.4);
    if (block.paragraphBox?.borders.left) assert.equal(block.paragraphBox.padding.left, 1.4);
  }
});

test("HTML top padding keeps the rule with its first line when the clearance overflows", () => {
  const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;widows:0;orphans:0";
  for (const padding of ["", ";padding-top:12pt"]) {
    const html = `<p style="${style}">${Array(51).fill("Before").join("<br>")}</p><p style="${style};border-top:2pt solid #cc0000${padding}">Bordered</p>`;
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, padding ? 2 : 1);
    const first = pdf.getPage(0).evaluateDisplayList();
    assert.equal(first.glyphs[0]!.baselineY, 792 - 38.75);
    assert.equal(first.glyphs.length, 51 * 6 + (padding ? 0 : 8));
    assert.equal(first.paths.length, padding ? 0 : 1);
    if (padding) {
      const last = pdf.getPage(1).evaluateDisplayList();
      assert.equal(last.glyphs.map(glyph => glyph.unicode).join(""), "Bordered");
      assert.equal(last.paths.length, 1);
      const start = last.paths[0]!.segments[0]!;
      assert.equal(start.kind, "move");
      if (start.kind === "move") assert.ok(start.y - 1 > last.glyphs[0]!.baselineY);
    }
  }
});

test("HTML top border clearance keeps the rule with its first line at a page boundary", () => {
  for (const border of ["", "border-top:2pt solid #cc0000"]) {
    const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;widows:0;orphans:0";
    const html = `<p style="${style};margin-top:5pt">${Array(51).fill("Before").join("<br>")}</p><p style="${style};${border}">Bordered</p>`;
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, border ? 2 : 1);
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 0);
    if (border) {
      const {glyphs, paths} = pdf.getPage(1).evaluateDisplayList();
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Bordered");
      assert.equal(paths.length, 1);
      const start = paths[0]!.segments[0]!;
      assert.equal(start.kind, "move");
      if (start.kind === "move") assert.ok(start.y - 1 > glyphs[0]!.baselineY);
    }
  }
});

for (const side of ["left", "right"] as const)
test(`HTML ${side} borders retain declaration order, colors, removal and paragraph scope`, () => {
  for (const [style, border] of [
    [`border-${side}:2pt solid #cc0000`, {width: 2, color: "cc0000"}],
    [`BORDER-${side.toUpperCase()}: /* comment */ #00c SOLID 1pt`, {width: 1, color: "0000cc"}],
    [`border-${side}:1pt solid rgb(0,0,204)`, {width: 1, color: "0000cc"}],
    [`border-${side}:2pt solid red;border-${side}:none`, undefined],
    [`border-${side}:2pt solid red;border-${side}:0 solid blue`, undefined],
    [`border-${side}:none;border-${side}:1pt solid blue`, {width: 1, color: "0000ff"}],
  ] as const) {
    const block = parseHtmlBlocks(`<p style="${style}">Text</p>`)[0]!;
    assert.deepEqual(block.paragraphBox?.borders[side], border, style);
    assert.equal(block.paragraphBox?.padding[side], border ? 1.4 : undefined, style);
  }
  const blocks = parseHtmlBlocks(`<p style="border-${side}:2pt solid red">A<span style="border-${side}:none">B</span></p><p>C</p><h1 style="border-${side}:2pt solid red">Heading</h1><p><span style="border-${side}:2pt solid red">D</span></p>`);
  assert.deepEqual(blocks.map(block => block.paragraphBox?.borders[side]?.width), [2, undefined, undefined, undefined]);
  for (const sides of [["top", side], [side, "top"], [side === "left" ? "right" : "left", side]] as const) {
    const [first, second] = sides;
    const [both] = parseHtmlBlocks(`<p style="border-${first}:2pt solid red;border-${second}:1pt solid blue">Text</p>`);
    assert.deepEqual(both!.paragraphBox, {borders: {[first]: {width: 2, color: "ff0000"}, [second]: {width: 1, color: "0000ff"}}, padding: {[first]: 1.4, [second]: 1.4}});
    const [block] = parseHtmlBlocks(`<p style="border-${first}:2pt solid red;border-${second}:1pt solid blue;border-${second}:none">Text</p>`);
    assert.deepEqual(block!.paragraphBox, {borders: {[first]: {width: 2, color: "ff0000"}}, padding: {[first]: 1.4}});
  }
});

for (const side of ["left", "right"] as const)
test(`HTML ${side} borders span each page fragment and stop before the following paragraph`, () => {
  const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;widows:0;orphans:0";
  const html = `<p style="${style};border-${side}:2pt solid #cc0000">${Array(54).fill("Line").join("<br>")}</p><p style="${style}">After</p>`;
  const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (const index of [0, 1]) {
    const {glyphs, paths} = pdf.getPage(index).evaluateDisplayList();
    assert.equal(paths.length, 1);
    assert.equal(paths[0]!.strokeWidth, 2);
    assert.deepEqual(paths[0]!.strokeColor, {r: 0.8, g: 0, b: 0});
    const first = paths[0]!.segments[0]!, last = paths[0]!.segments[1]!;
    assert.equal(first.kind, "move"); assert.equal(last.kind, "line");
    if (first.kind !== "move" || last.kind !== "line") throw new Error("Expected a vertical rule");
    const x = side === "left" ? 57.7 : 582.65;
    assert.deepEqual([first.x, last.x], [x, x]);
    const lineStarts = glyphs.filter(glyph => glyph.unicode === "L");
    assert.equal(lineStarts.length, index === 0 ? 52 : 2);
    assert.ok(Math.abs(first.y - lineStarts[0]!.baselineY - 10.35) < 0.000001);
    assert.ok(Math.abs(last.y - lineStarts.at(-1)!.baselineY + 3.6) < 0.000001);
    for (const glyph of lineStarts) assert.ok(Math.abs(glyph.matrix[4] - (side === "left" ? 60.2 : 56.8)) < 0.000001);
    if (index === 1) {
      const after = glyphs.find(glyph => glyph.unicode === "A")!;
      assert.ok(Math.abs(after.matrix[4] - 56.8) < 0.000001);
      assert.ok(after.baselineY < last.y);
    }
  }
});

test("HTML left padding uses the final named-side length only for a visible paragraph border", () => {
  const border = "border-left:2pt solid #cc0000";
  for (const [style, space] of [
    [`padding-left:4pt;${border}`, 4],
    [`${border};padding-left:4pt;${border}`, 4],
    [`${border};PADDING-LEFT: /* clearance */ 12PT`, 12],
    [`${border};padding-left:4pt;padding-left:0`, 1.4],
    ...["-1pt", "auto", "10%", "4pt 12pt", "1e100pt"].map(value => [`${border};padding-left:4pt;padding-left:${value}`, 4] as const),
    [`padding-left:4pt;${border};border-left:none`, undefined],
    [`${border};padding-left:4pt;border-left:0 solid red`, undefined],
    ["padding-left:4pt;border-bottom:2pt solid red", undefined],
    ["padding-left:4pt;border-top:2pt solid red;border-right:2pt solid red", undefined],
  ] as const) {
    const block = parseHtmlBlocks(`<p style="${style}">Text</p>`)[0]!;
    assert.equal(block.paragraphBox?.padding.left, space, style);
    if (block.bottomBorder) assert.equal(block.bottomBorder.space, 1.4);
    for (const side of ["top", "right"] as const) {
      if (block.paragraphBox?.borders[side]) assert.equal(block.paragraphBox.padding[side], 1.4);
    }
  }
});

test("HTML right padding uses the final named-side length only for a visible paragraph border", () => {
  const border = "border-right:2pt solid #cc0000";
  for (const [style, space] of [
    [`padding-right:4pt;${border}`, 4],
    [`${border};padding-right:4pt;${border}`, 4],
    [`${border};PADDING-RIGHT: /* clearance */ 12PT`, 12],
    [`${border};padding-right:4pt;padding-right:0`, 1.4],
    ...["-1pt", "auto", "10%", "4pt 12pt", "1e100pt"].map(value => [`${border};padding-right:4pt;padding-right:${value}`, 4] as const),
    [`padding-right:4pt;${border};border-right:none`, undefined],
    [`${border};padding-right:4pt;border-right:0 solid red`, undefined],
    ["padding-right:4pt;border-bottom:2pt solid red", undefined],
    ["padding-right:4pt;border-top:2pt solid red;border-left:2pt solid red", undefined],
  ] as const) {
    const block = parseHtmlBlocks(`<p style="${style}">Text</p>`)[0]!;
    assert.equal(block.paragraphBox?.padding.right, space, style);
    if (block.bottomBorder) assert.equal(block.bottomBorder.space, 1.4);
    for (const side of ["top", "left"] as const) {
      if (block.paragraphBox?.borders[side]) assert.equal(block.paragraphBox.padding[side], 1.4);
    }
  }
});

test("HTML left padding reduces wrap width and preserves the rule across page fragments", () => {
  const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;widows:0;orphans:0";
  for (const padding of ["", ";padding-left:12pt"]) {
    const html = `<p style="${style}">${Array(51).fill("Before").join("<br>")}</p><p style="${style};margin-right:386pt;border-left:2pt solid #cc0000${padding}">AAAA BBBB CCCC DDDD</p><p style="${style}">After</p>`;
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 2);
    for (const index of [0, 1]) {
      const {glyphs, paths} = pdf.getPage(index).evaluateDisplayList();
      const expected = index === 0 ? padding ? "AAAA BBBB CCCC" : "AAAA BBBB CCCC DDDD" : padding ? "DDDD" : "";
      const target = glyphs.filter(glyph => Math.abs(glyph.matrix[4] - (padding ? 70.8 : 60.2)) < 0.000001);
      assert.equal(target.length, expected ? 1 : 0);
      if (expected) {
        assert.equal(glyphs.filter(glyph => glyph.baselineY === target[0]!.baselineY).map(glyph => glyph.unicode).join("").trimEnd(), expected);
        assert.equal(paths.length, 1);
        assert.deepEqual(paths[0]!.segments, [
          {kind: "move", x: 57.7, y: target[0]!.baselineY + 10.35},
          {kind: "line", x: 57.7, y: target[0]!.baselineY - 3.6}
        ]);
      } else assert.equal(paths.length, 0);
      const unrelated = glyphs.find(glyph => glyph.unicode === (index === 0 ? "B" : "A"))!;
      assert.ok(Math.abs(unrelated.matrix[4] - 56.8) < 0.000001);
    }
  }
});

test("HTML right padding reduces wrap width without indenting text or moving the rule", () => {
  const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;widows:0;orphans:0";
  for (const padding of ["", ";padding-right:12pt"]) {
    const html = `<p style="${style}">${Array(51).fill("Before").join("<br>")}</p><p style="${style};margin-right:386pt;border-right:2pt solid #cc0000${padding}">AAAA BBBB CCCC DDDD</p><p style="${style}">After</p>`;
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 2);
    for (const index of [0, 1]) {
      const {glyphs, paths} = pdf.getPage(index).evaluateDisplayList();
      const target = index === 0 ? glyphs.slice(51 * 6) : glyphs.slice(0, -5);
      const expected = index === 0 ? padding ? "AAAA BBBB CCCC" : "AAAA BBBB CCCC DDDD" : padding ? "DDDD" : "";
      assert.equal(target.map(glyph => glyph.unicode).join("").trimEnd(), expected);
      assert.equal(paths.length, expected ? 1 : 0);
      if (expected) {
        assert.ok(Math.abs(target[0]!.matrix[4] - 56.8) < 0.000001);
        assert.deepEqual(paths[0]!.segments, [
          {kind: "move", x: 196.65, y: target[0]!.baselineY + 10.35},
          {kind: "line", x: 196.65, y: target[0]!.baselineY - 3.6}
        ]);
      }
      const unrelated = index === 0 ? glyphs[0]! : glyphs.at(-5)!;
      assert.ok(Math.abs(unrelated.matrix[4] - 56.8) < 0.000001);
    }
  }
});

test("HTML left and right borders retain separate continuous rules", () => {
  const html = rightSamples.find(sample => sample.name === "wrap-right")!.html.replace("border-right:", "border-left:1pt solid #0000cc;border-right:");
  const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {glyphs, paths} = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(paths.length, 2);
  for (const [index, x, width, color] of [[0, 193.65, 2, {r: 0.8, g: 0, b: 0}], [1, 57.2, 1, {r: 0, g: 0, b: 0.8}]] as const) {
    const border = paths[index]!;
    assert.equal(border.strokeWidth, width);
    assert.deepEqual(border.strokeColor, color);
    assert.deepEqual(border.segments, [{kind: "move", x, y: 792 - 42.4}, {kind: "line", x, y: 792 - 84.35}]);
  }
  const target = glyphs.filter(glyph => glyph.baselineY === 792 - 52.75);
  assert.equal(target.map(glyph => glyph.unicode).join("").trimEnd(), "AAAA BBBB CCCC");
  assert.ok(Math.abs(target[0]!.matrix[4] - 59.2) < 0.000001);
});

for (const side of ["bottom", "bottom-dotted", "bottom-dashed", "bottom-double", "bottom-padding", "top", "top-padding", "left", "left-padding", "right", "right-padding"] as const)
for (const failure of ["input limit", "output limit", "cancel"] as const)
test(`HTML ${side} border PDF output stays atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(`cancel HTML ${side} border`);
  const input = new TextEncoder().encode(samples.find(sample => sample.name === (side === "bottom-padding" ? "bottom-twelve" : side === "top-padding" ? "top-twelve" : side === "left-padding" ? "left-twelve" : side === "right-padding" ? "right-twelve" : `${side}-red2`))!.html);
  const previous = new TextEncoder().encode("previous PDF"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.html"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: {async write() {}}, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
