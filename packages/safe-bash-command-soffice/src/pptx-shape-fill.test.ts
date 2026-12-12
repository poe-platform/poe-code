import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const original = new Uint8Array(readFileSync(new URL("./fixtures/presentation-shape-fill.pptx", import.meta.url)));
const solid = (color: string, alpha = 100000) => `<a:solidFill><a:srgbClr val="${color}"><a:alpha val="${alpha}"/></a:srgbClr></a:solidFill>`;
function shape(fill: string, text = "", x = 72, y = 144, width = 288, height = 108, geometry = "rect", rotation = 0) {
  return `<p:sp><p:spPr><a:xfrm rot="${rotation * 60000}"><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${width * 12700}" cy="${height * 12700}"/></a:xfrm><a:prstGeom prst="${geometry}"/>${fill}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}
function deck(content: string) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${content}</p:spTree></p:cSld></p:sld>`)
  });
}
async function convert(input: Uint8Array, format = "pdf") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function pixel(raster: ReturnType<typeof decodePngImage>, x: number, y: number) {
  const offset = (y * raster.width + x) * 4;
  return Array.from(raster.data.subarray(offset, offset + 4));
}

// Colors and top-origin bounds recorded from LibreOffice WASM 24.8.8.0.0.
for (const [name, rgb] of [
  ["shadow-none", [255, 0, 0]],
  ["shape-fill-theme-black", [0, 0, 0]],
  ["shape-fill-theme-accent", [79, 129, 189]],
  ["shape-fill-theme-custom", [160, 48, 192]],
  ["shape-fill-theme-direct-custom", [160, 48, 192]]
] as const) it(`paints the explicit shape fill at its authored bounds: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-${name}.pptx`, import.meta.url)));
  const pdf = await convert(input), page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(pdf.pageCount, 1);
  assert.equal(paths.length, 1, "the rectangle must remain visible");
  const fill = paths[0]!;
  assert.ok(fill.fillColor);
  for (const [channel, expected] of [["r", rgb[0]], ["g", rgb[1]], ["b", rgb[2]]] as const)
    assert.ok(Math.abs(fill.fillColor[channel] * 255 - expected) < 0.001);
  assert.deepEqual(fill.segments, [{kind:"rect",x:72,y:396,width:144,height:72}]);
  const rect = fill.segments[0]!;
  assert.ok(rect.kind === "rect");
  const bounds = [rect.x, page.height - rect.y - rect.height, rect.x + rect.width, page.height - rect.y];
  for (const [i, recorded] of [71.972, 71.972, 215.943, 143.943].entries())
    assert.ok(Math.abs(bounds[i]! - recorded) < 0.06, "matches WASM bounds within coordinate rounding");
  assert.deepEqual(pixel(decodePngImage(page.renderToPng({scale:1})), 100, 100), [...rgb, 255]);
});

for (const [name, fill, expected] of [
  ["opaque", '<a:solidFill><a:schemeClr val="tx1"/></a:solidFill>', [160, 48, 192, 255]],
  ["half opacity", '<a:solidFill><a:schemeClr val="tx1"><a:alpha val="50000"/></a:schemeClr></a:solidFill>', [80, 24, 224, 255]],
  ["transparent", '<a:solidFill><a:schemeClr val="tx1"><a:alpha val="0"/></a:schemeClr></a:solidFill>', [0, 0, 255, 255]],
  ["no fill", '<a:noFill/>', [0, 0, 255, 255]]
] as const) it(`keeps mapped theme shape fills behind text and in source order: ${name}`, async () => {
  const entries = readZipArchiveEntries(deck(""));
  entries.set("ppt/_rels/presentation.xml.rels", encode('<Relationships><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/selected.xml"/></Relationships>'));
  entries.set("ppt/theme/selected.xml", encode('<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:accent1><a:srgbClr val="A030C0"/></a:accent1></a:clrScheme></a:themeElements></a:theme>'));
  // A slide override must select the custom accent instead of the default tx1 black.
  entries.set("ppt/slides/slide1.xml", encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${
    shape(solid("0000FF"), "COVERED") + shape(fill, "VISIBLE") + shape(solid("00FF00"), "LAST", 400)
  }</p:spTree></p:cSld><p:clrMapOvr><a:overrideClrMapping tx1="accent1"/></p:clrMapOvr></p:sld>`));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries))), page = pdf.getPage(0);
  const display = page.evaluateDisplayList(), painted = name === "opaque" || name === "half opacity";
  assert.equal(display.paths.length, painted ? 3 : 2);
  const raster = decodePngImage(page.renderToPng({scale:1}));
  const blended = pixel(raster, 100, 220);
  for (const [i, channel] of expected.entries())
    assert.ok(Math.abs(blended[i]! - channel) <= (name === "half opacity" ? 1 : 0), "retains fill opacity within raster rounding");
  assert.deepEqual(pixel(raster, 450, 220), [0, 255, 0, 255]);
  assert.ok(pdf.extractText().includes("VISIBLE"));
  const kinds = display.operations!.map(operation => operation.kind);
  const fills = kinds.flatMap((kind, index) => kind === "path" ? [index] : []);
  for (let i = 0; i < fills.length; i++)
    assert.ok(kinds.slice(fills[i]! + 1, fills[i + 1]).includes("glyph"), "each fill precedes its text and the next fill");
  assert.ok(display.glyphs.every(glyph => glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0));
});

it("paints the attached green rectangle at its source bounds behind its text", async () => {
  const pdf = await convert(original), page = pdf.getPage(0);
  assert.ok(pdf.extractText().includes("SHAPE marker"));
  const fill = page.evaluateDisplayList().paths.find(path => path.fillColor && Math.abs(path.fillColor.g - 150 / 255) < 0.00001);
  assert.ok(fill, "the green shape must be painted");
  assert.deepEqual(fill.segments.find(segment => segment.kind === "rect"), {kind: "rect", x: 72, y: 288, width: 288, height: 108});
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  for (const [x, y] of [[73, 145], [359, 251]]) assert.deepEqual(pixel(raster, x!, y!), [30, 150, 80, 255]);
  // Outside the colored silhouette, the selected theme can still paint its gray shadow.
  for (const [x, y] of [[71, 144], [360, 252]]) {
    const rgba = pixel(raster, x!, y!);
    assert.deepEqual(rgba, [rgba[0], rgba[0], rgba[0], 255]);
  }
  for (const glyph of page.evaluateDisplayList().glyphs) assert.deepEqual(glyph.color, {r:1,g:1,b:1});
  let whiteText = false;
  for (let y = 145; y < 251; y++) for (let x = 73; x < 359; x++) {
    const [r, g, b] = pixel(raster, x, y);
    if (r === 255 && g === 255 && b === 255) whiteText = true;
  }
  assert.ok(whiteText, "source theme's white text must remain visible over the green fill");
});

it("paints overlapping rectangles in source order, including a rectangle without text", async () => {
  const pdf = await convert(deck(shape(solid("1E9650"), "COVERED") + shape(solid("0000FF"), "", 72, 144, 144, 108) + shape(solid("FF0000"), "TOP", 250, 170, 180, 108)));
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, 100, 180), [0, 0, 255, 255]);
  assert.deepEqual(pixel(raster, 240, 200), [30, 150, 80, 255]);
  assert.deepEqual(pixel(raster, 300, 220), [255, 0, 0, 255]);
  for (let y = 145; y < 250; y++) for (let x = 73; x < 215; x++)
    assert.deepEqual(pixel(raster, x, y), [0, 0, 255, 255], "later fill must cover earlier text as well as its fill");
  assert.ok(pdf.extractText().includes("TOP"));
});

for (const [name, fill] of [["no fill", "<a:noFill/>"], ["transparent", solid("FF0000", 0)], ["absent fill", ""], ["outline only", `<a:ln>${solid("FF0000")}</a:ln>`]])
  it(`preserves underlying shapes and visible text for ${name}`, async () => {
    const pdf = await convert(deck(shape(solid("1E9650")) + shape(fill!, "VISIBLE")));
    const page = pdf.getPage(0), raster = decodePngImage(page.renderToPng({scale: 1}));
    const paths = page.evaluateDisplayList().paths;
    assert.equal(paths.length, name === "outline only" ? 2 : 1);
    if (name === "outline only") {
      assert.deepEqual(paths[1]!.strokeColor, {r:1,g:0,b:0});
      assert.equal(paths[1]!.strokeWidth, 1);
      assert.equal(paths[1]!.fillColor, undefined);
    }
    assert.deepEqual(pixel(raster, 100, 220), [30, 150, 80, 255]);
    assert.ok(pdf.extractText().includes("VISIBLE"));
    assert.ok(raster.data.some((value, index) => index % 4 === 1 && value < 100), "transparent fill must not hide the text");
  });

it("composites partial transparency over prior shapes without fading its text or the next shape", async () => {
  const pdf = await convert(deck(shape(solid("0000FF")) + shape(solid("FF0000", 50000), "VISIBLE") + shape(solid("00FF00"), "", 400)));
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 1}));
  const blended = pixel(raster, 100, 220);
  assert.ok(Math.abs(blended[0]! - 128) <= 1 && blended[1] === 0 && Math.abs(blended[2]! - 128) <= 1);
  assert.deepEqual(pixel(raster, 450, 220), [0, 255, 0, 255]);
  assert.ok(raster.data.some((value, index) => index % 4 === 0 && value === 0 && raster.data[index + 1] === 0 && raster.data[index + 2] === 0), "text remains opaque");
});

it("does not paint other preset geometries as rectangles", async () => {
  const pdf = await convert(deck(shape(solid("FF0000"), "PENTAGON", 72, 144, 288, 108, "pentagon")));
  assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 0);
  assert.ok(pdf.extractText().includes("PENTAGON"));
});

for (const filtered of [false, true]) it(`keeps opacity resources with their own page (reordered: ${filtered})`, async () => {
  const entries = readZipArchiveEntries(deck(shape(solid("FF0000", 50000))));
  entries.set("ppt/slides/slide2.xml", encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${shape(solid("0000FF"))}</p:spTree></p:cSld></p:sld>`));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), filtered ? 'pdf:impress_pdf_Export:{"PageRange":"2,1"}' : "pdf");
  assert.equal(pdf.pageCount, 2);
  const translucent = pdf.getPage(filtered ? 1 : 0), opaque = pdf.getPage(filtered ? 0 : 1);
  assert.deepEqual(pixel(decodePngImage(translucent.renderToPng({scale: 1})), 100, 220), [255, 128, 128, 255]);
  assert.deepEqual(pixel(decodePngImage(opaque.renderToPng({scale: 1})), 100, 220), [0, 0, 255, 255]);
});

for (const fill of [solid("NOTRGB"), solid("FF0000", 100001), solid("FF0000", -1)])
  it("rejects malformed rectangle fills without replacing existing output", async () => {
    const fs = createMemoryFuseFileSystem(), input = deck(shape(fill)), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
        filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 1);
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  });

for (const mode of ["budget", "cancel"] as const) it(`preserves source and existing output on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel rectangle conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", original); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});

for (const [name, input, x, y, width, height] of [
  ["attached ellipse", new Uint8Array(readFileSync(new URL("./fixtures/presentation-filled-ellipse.pptx", import.meta.url))), 72, 72, 144, 72],
  ["circle", deck(shape(solid("FF0000"), "", 72, 72, 72, 72, "ellipse")), 72, 72, 72, 72],
  ["translated ellipse", deck(shape(solid("FF0000"), "", 240, 180, 144, 72, "ellipse")), 240, 180, 144, 72]
] as const) it(`paints ${name} with curved bounds and clear corners`, async () => {
  const pdf = await convert(input), page = pdf.getPage(0);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, x + width / 2, y + height / 2), [255, 0, 0, 255]);
  for (const [px, py] of [[x, y], [x + width - 1, y], [x, y + height - 1], [x + width - 1, y + height - 1]])
    assert.deepEqual(pixel(raster, px!, py!), [255, 255, 255, 255]);
  let red = 0, minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let py = 0; py < raster.height; py++) for (let px = 0; px < raster.width; px++) {
    const offset = (py * raster.width + px) * 4;
    if (raster.data[offset] !== 255 || raster.data[offset + 1] !== 0 || raster.data[offset + 2] !== 0) continue;
    red++; minX = Math.min(minX, px); minY = Math.min(minY, py); maxX = Math.max(maxX, px); maxY = Math.max(maxY, py);
  }
  assert.deepEqual([minX, minY, maxX, maxY], [x, y, x + width - 1, y + height - 1]);
  assert.ok(Math.abs(red - Math.PI * width * height / 4) < width + height, `ellipse area: ${red}`);
  if (name === "attached ellipse") assert.ok(Math.abs(red - 8084) < 144, `WASM reference area: ${red}`);
});

it("preserves ellipse fill color and opacity over a rectangle", async () => {
  const pdf = await convert(deck(shape(solid("0000FF")) + shape(solid("FF0000", 50000), "", 72, 144, 288, 108, "ellipse")));
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, 216, 198), [128, 0, 128, 255]);
  assert.deepEqual(pixel(raster, 73, 145), [0, 0, 255, 255]);
});


it("paints the attached red triangle with its three authored vertices", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/presentation-filled-triangle.pptx", import.meta.url)));
  const pdf = await convert(input), page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(paths[0]!.segments, [
    {kind: "move", x: 72, y: 396}, {kind: "line", x: 144, y: 468},
    {kind: "line", x: 216, y: 396}, {kind: "close"}
  ]);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, 144, 100), [255, 0, 0, 255]);
  assert.deepEqual(pixel(raster, 74, 74), [255, 255, 255, 255]);
});

it("rotates a translucent triangle about its center and retains shape/text source order", async () => {
  const pdf = await convert(deck(
    shape(solid("0000FF"), "COVERED", 72, 72, 144, 72) +
    shape(solid("FF0000", 50000), "VISIBLE", 72, 72, 144, 72, "triangle", 90) +
    shape(solid("00FF00"), "LAST", 300, 72, 144, 72)
  ));
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.paths.length, 3);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, 140, 130), [128, 0, 128, 255]);
  assert.deepEqual(pixel(raster, 170, 130), [0, 0, 255, 255]);
  assert.deepEqual(pixel(raster, 350, 130), [0, 255, 0, 255]);
  assert.ok(pdf.extractText().includes("VISIBLE"));
  const kinds = display.operations!.map(operation => operation.kind);
  const fills = kinds.flatMap((kind, index) => kind === "path" ? [index] : []);
  assert.equal(fills.length, 3);
  for (let i = 0; i < fills.length; i++)
    assert.ok(kinds.slice(fills[i]! + 1, fills[i + 1]).includes("glyph"), "each fill precedes its own text and the next fill");
});

it("paints the attached rounded rectangle with 12pt curved corners and authored bounds", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/presentation-filled-roundrect.pptx", import.meta.url)));
  const page = (await convert(input)).getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1, "rounded rectangle must be painted");
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  for (const [x, y] of [[84, 72], [72, 84], [215, 84], [84, 143], [74, 80], [144, 108]])
    assert.deepEqual(pixel(raster, x!, y!), [255, 0, 0, 255]);
  // A neutral theme shadow may extend beyond the red silhouette.
  for (const [x, y] of [[72, 72], [215, 72], [72, 143], [215, 143], [71, 108], [216, 108], [144, 71], [144, 144]]) {
    const rgba = pixel(raster, x!, y!);
    assert.deepEqual(rgba, [rgba[0], rgba[0], rgba[0], 255]);
  }
  let red = 0;
  for (let i = 0; i < raster.data.length; i += 4)
    if (raster.data[i] === 255 && raster.data[i + 1] === 0 && raster.data[i + 2] === 0) red++;
  assert.ok(Math.abs(red - (144 * 72 - (4 - Math.PI) * 12 * 12)) < 60, `rounded area: ${red}`);
});

it("rotates translucent rounded rectangles and preserves shape and text source order", async () => {
  const page = (await convert(deck(shape(solid("0000FF"), "COVERED", 72, 72, 144, 72)
    + shape(solid("FF0000", 50000), "TOP", 72, 72, 144, 72, "roundRect", 90)
    + shape(solid("00FF00"), "", 300, 72, 72, 72)))).getPage(0);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, 144, 120), [128, 0, 128, 255]);
  assert.deepEqual(pixel(raster, 144, 40), [255, 128, 128, 255]);
  assert.deepEqual(pixel(raster, 108, 36), [255, 255, 255, 255]);
  assert.deepEqual(pixel(raster, 90, 120), [0, 0, 255, 255]);
  assert.deepEqual(pixel(raster, 330, 110), [0, 255, 0, 255]);
  const display = page.evaluateDisplayList();
  assert.ok(display.glyphs.some(glyph => glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0));
  const kinds = display.operations!.map(operation => operation.kind);
  const fills = kinds.flatMap((kind, index) => kind === "path" ? [index] : []);
  assert.equal(fills.length, 3);
  for (let i = 0; i < 2; i++)
    assert.ok(kinds.slice(fills[i]! + 1, fills[i + 1]).includes("glyph"), "each fill precedes its text and the next shape");
});


it("paints the attached red diamond with four edge-center vertices at authored bounds", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/presentation-filled-diamond.pptx", import.meta.url)));
  const page = (await convert(input)).getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1, "diamond must be painted");
  assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(paths[0]!.segments, [
    {kind: "move", x: 72, y: 432}, {kind: "line", x: 144, y: 468},
    {kind: "line", x: 216, y: 432}, {kind: "line", x: 144, y: 396}, {kind: "close"}
  ]);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, 144, 108), [255, 0, 0, 255]);
  // A neutral theme shadow may extend beyond the red silhouette.
  for (const [x, y] of [[73, 73], [214, 73], [73, 142], [214, 142], [71, 108], [216, 108]]) {
    const rgba = pixel(raster, x!, y!);
    assert.deepEqual(rgba, [rgba[0], rgba[0], rgba[0], 255]);
  }
});

it("rotates a translucent diamond and preserves shape/text source order", async () => {
  const pdf = await convert(deck(shape(solid("0000FF"), "BELOW", 72, 72, 144, 72)
    + shape(solid("FF0000", 50000), "TOP", 72, 72, 144, 72, "diamond", 90)
    + shape(solid("00FF00"), "LAST", 300, 72, 144, 72)));
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.paths.length, 3);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.deepEqual(pixel(raster, 144, 130), [128, 0, 128, 255]);
  assert.deepEqual(pixel(raster, 144, 45), [255, 128, 128, 255]);
  assert.deepEqual(pixel(raster, 175, 130), [0, 0, 255, 255]);
  assert.deepEqual(pixel(raster, 350, 130), [0, 255, 0, 255]);
  assert.ok(pdf.extractText().includes("TOP"));
  const kinds = display.operations!.map(operation => operation.kind);
  const fills = kinds.flatMap((kind, index) => kind === "path" ? [index] : []);
  for (let i = 0; i < fills.length; i++)
    assert.ok(kinds.slice(fills[i]! + 1, fills[i + 1]).includes("glyph"), "each fill precedes its own text and the next fill");
});

for (const [name, dx, color] of [["none", 0, undefined], ["black-right6", 6, {r:0,g:0,b:0}], ["blue-left12", -12, {r:0,g:0,b:1}]] as const)
  it(`retains the attached hard outer shadow: ${name}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-shadow-${name}.pptx`, import.meta.url)));
    const page = (await convert(input)).getPage(0), paths = page.evaluateDisplayList().paths;
    assert.equal(paths.length, color ? 2 : 1);
    const foreground = paths.at(-1)!;
    assert.deepEqual(foreground.fillColor, {r:1,g:0,b:0});
    assert.deepEqual(foreground.segments, [{kind:"rect",x:72,y:396,width:144,height:72}]);
    if (color) {
      assert.deepEqual(paths[0]!.fillColor, color);
      assert.deepEqual(paths[0]!.segments, [{kind:"rect",x:72+dx,y:396,width:144,height:72}]);
      // Recorded WASM offsets are +6.009 and -11.991 points.
      assert.ok(Math.abs(dx - (dx > 0 ? 6.009 : -11.991)) < 0.02);
    }
    assert.deepEqual(pixel(decodePngImage(page.renderToPng({scale:1})), 100, 100), [255,0,0,255]);
  });

// Bounds recorded from LibreOffice WASM 24.8.8.0.0, in top-origin points.
// The supplied sy=150000 control retains ordinary height in that build.
for (const [name, bounds, outside] of [
  ["wide150", [41.981,71.972,257.924,143.943], 0],
  ["narrow50", [113.981,71.972,185.981,143.943], 255],
  ["tall150", [77.981,71.972,221.953,143.943], 0]
] as const) it(`preserves the recorded shadow size without resizing its foreground: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-shadow-${name}.pptx`, import.meta.url)));
  const page = (await convert(input)).getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0]!.fillColor, {r:0,g:0,b:0});
  const rect = paths[0]!.segments[0]!;
  assert.equal(rect.kind, "rect");
  if (rect.kind !== "rect") return;
  const actual = [rect.x, 540-rect.y-rect.height, rect.x+rect.width, 540-rect.y];
  actual.forEach((value, i) => assert.ok(Math.abs(value-bounds[i]!) < 0.1, `${actual} vs ${bounds}`));
  assert.deepEqual(paths.at(-1)!.fillColor, {r:1,g:0,b:0});
  assert.deepEqual(paths.at(-1)!.segments, [{kind:"rect",x:72,y:396,width:144,height:72}]);
  const raster = decodePngImage(page.renderToPng({scale:2}));
  assert.deepEqual(pixel(raster,440,200), [outside,outside,outside,255]);
  assert.deepEqual(pixel(raster,100,200), name === "wide150" ? [0,0,0,255] : [255,255,255,255]);
  assert.deepEqual(pixel(raster,200,200), [255,0,0,255]);
  for (const y of [71,144]) assert.deepEqual(pixel(raster,440,y*2), [255,255,255,255]);
});

const hardShadow = '<a:effectLst><a:outerShdw dist="152400" dir="5400000"><a:srgbClr val="0000FF"/></a:outerShdw></a:effectLst>';
for (const skew of ["kx", "ky"] as const)
  for (const [color, alpha, distance, direction] of [
    ["000000", 100000, 76200, 0],
    ["0000FF", 100000, 152400, 10800000],
    ["000000", 50000, 76200, 0]
  ] as const) it(`preserves shadow color, opacity and offset with ${skew}: ${color}/${alpha}/${direction}`, async () => {
    const pages = [];
    for (const attribute of ["", `${skew}="0"`, `${skew}="900000"`]) {
      const effect = `<a:effectLst><a:outerShdw dist="${distance}" dir="${direction}" ${attribute}><a:srgbClr val="${color}"><a:alpha val="${alpha}"/></a:srgbClr></a:outerShdw></a:effectLst>`;
      pages.push((await convert(deck(shape(solid("FF0000") + effect, "", 72, 72, 144, 72)))).getPage(0));
    }
    const control = pages[0]!, paths = control.evaluateDisplayList().paths;
    assert.equal(paths.length, 2);
    assert.deepEqual(paths.at(-1)!.fillColor, {r:1,g:0,b:0});
    assert.deepEqual(paths.at(-1)!.segments, [{kind:"rect",x:72,y:396,width:144,height:72}]);
    // LibreOffice WASM 24.8.8.0.0 renders kx/ky=900000 identically to
    // the ordinary shadow: bounds 77.981,71.972..221.953,143.943 for black/right6.
    const raster = control.renderToPng({scale:1});
    for (const page of pages.slice(1)) {
      assert.deepEqual(page.evaluateDisplayList().paths, paths);
      assert.deepEqual(page.renderToPng({scale:1}), raster);
    }
  });

for (const [name, opacity, gray] of [["alpha50", 0.5, 128], ["alpha0", 0, 255], ["black-right6", 1, 0]] as const)
  it(`composites the attached outer shadow at its authored opacity: ${name}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-shadow-${name}.pptx`, import.meta.url)));
    const page = (await convert(input)).getPage(0), paths = page.evaluateDisplayList().paths;
    assert.equal(paths.length, opacity ? 2 : 1);
    assert.deepEqual(paths.at(-1)!.fillColor, {r:1,g:0,b:0});
    assert.deepEqual(paths.at(-1)!.segments, [{kind:"rect",x:72,y:396,width:144,height:72}]);
    if (opacity) {
      assert.deepEqual(paths[0]!.fillColor, {r:0,g:0,b:0});
      assert.deepEqual(paths[0]!.segments, [{kind:"rect",x:78,y:396,width:144,height:72}]);
    }
    const raster = decodePngImage(page.renderToPng({scale:2}));
    // Recorded LibreOffice WASM pixels at 144 DPI: half black is gray 128.
    assert.deepEqual(pixel(raster,440,200), [gray,gray,gray,255]);
    assert.deepEqual(pixel(raster,200,200), [255,0,0,255]);
    for (const [x,y] of [[77,100],[220,71],[222,100],[220,144]])
      assert.deepEqual(pixel(raster,x!*2,y!*2), x === 77 ? [255,0,0,255] : [255,255,255,255]);
  });

it("uses the triangle silhouette for a downward shadow behind its foreground and text", async () => {
  const page = (await convert(deck(shape(solid("FF0000") + hardShadow, "TOP", 72, 72, 144, 72, "triangle")))).getPage(0);
  const paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0]!.fillColor, {r:0,g:0,b:1});
  assert.deepEqual(paths[0]!.segments, [
    {kind:"move",x:72,y:384}, {kind:"line",x:144,y:456},
    {kind:"line",x:216,y:384}, {kind:"close"}
  ]);
  const raster = decodePngImage(page.renderToPng({scale:1}));
  assert.deepEqual(pixel(raster,144,150), [0,0,255,255]);
  assert.deepEqual(pixel(raster,144,130), [255,0,0,255]);
  assert.deepEqual(pixel(raster,73,85), [255,255,255,255]);
  assert.ok(page.evaluateDisplayList().operations!.findIndex(op => op.kind === "glyph") > 1);
});

for (const mode of ["budget", "cancel"] as const) it(`keeps shadow conversion atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck(shape(solid("FF0000") + hardShadow)), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel shadow conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes:8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
