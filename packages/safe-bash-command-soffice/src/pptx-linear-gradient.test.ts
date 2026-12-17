import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

function gradient(angle = 0, stops: readonly (readonly [number, string])[] = [[0, "FF0000"], [100000, "0000FF"]], scaled = true) {
  return `<a:gradFill><a:gsLst>${stops.map(([position, color]) => `<a:gs pos="${position}">${color.startsWith("<") ? color : `<a:srgbClr val="${color}"/>`}</a:gs>`).join("")}</a:gsLst><a:lin ang="${angle}" scaled="${Number(scaled)}"/></a:gradFill>`;
}
function deck(fill: string, geometry = "rect", {rotation = 0, width = 288, height = 144, flipH = false, flipV = false} = {}) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const shape = (x: number, paint: string, text: string) => `<p:sp><p:spPr><a:xfrm rot="${rotation}" flipH="${Number(flipH)}" flipV="${Number(flipV)}"><a:off x="${x * 12700}" y="914400"/><a:ext cx="${width * 12700}" cy="${height * 12700}"/></a:xfrm><a:prstGeom prst="${geometry}"/>${paint}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2400"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  return createStoredZipArchive({
    "ppt/_rels/presentation.xml.rels": encode('<Relationships><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "ppt/theme/theme1.xml": encode('<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme></a:themeElements></a:theme>'),
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${shape(72, fill, "Gradient")}${shape(500, '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>', "Solid")}</p:spTree></p:cSld></p:sld>`)
  });
}

for (const route of ["command", "file"] as const) it(`paints an explicit linear PPTX gradient and preserves its solid control (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = deck(gradient());
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let diagnostic = "";
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const pixel = (x: number, y: number) => [...raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
    assert.ok(pixel(90, 170)[0]! > 220 && pixel(90, 170)[2]! < 35, "gradient starts red");
    assert.ok(pixel(340, 170)[2]! > 220 && pixel(340, 170)[0]! < 35, "gradient ends blue");
    assert.deepEqual(pixel(650, 170), [255, 0, 0], "solid control stays red");
    assert.deepEqual(pixel(50, 170), [255, 255, 255], "fill respects shape placement");
    const text = page.extractText();
    assert.ok(text.includes("Gradient") && text.includes("Solid"));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await fs.destroy(); }
});

for (const [name, fill, points] of [
  ["vertical", gradient(5400000), [[216, 80, [240, 0, 15]], [216, 205, [18, 0, 237]]]],
  ["reversed", gradient(10800000), [[90, 170, [16, 0, 239]], [340, 170, [238, 0, 17]]]],
  ["upward", gradient(16200000), [[216, 80, [15, 0, 240]], [216, 205, [237, 0, 18]]]],
  // At these offsets from the center, projection onto (width, height)
  // covers 15% of the corner-to-corner gradient span in either direction.
  ["scaled diagonal", gradient(2700000), [[288, 108, [89, 0, 166]], [144, 180, [166, 0, 89]]]],
  ["unscaled diagonal", gradient(2700000, undefined, false), [[288, 108, [106, 0, 149]], [144, 180, [149, 0, 106]]]],
  ["interior and intermediate stops", gradient(0, [[20000, "FF0000"], [50000, "00FF00"], [80000, "0000FF"]]),
    [[90, 170, [255, 0, 0]], [173, 170, [127, 128, 0]], [216, 170, [0, 254, 1]], [340, 170, [0, 0, 255]]]]
] as const) it(`paints ${name} gradient colors at their authored positions`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", deck(fill));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const raster = decodePngImage(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).renderToPng({scale: 1}));
    for (const [x, y, expected] of points) {
      const actual = [...raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
      assert.ok(actual.every((value, channel) => Math.abs(value - expected[channel]!) <= 4), `${name} at (${x},${y}): ${actual} != ${expected}`);
    }
  } finally { await fs.destroy(); }
});

for (const [width, height] of [[288, 96], [96, 288], [144, 144]] as const)
for (const angle of [30, 45])
for (const scaled of [false, true]) it(`uses the authored direction for ${width}x${height}, ${angle} degrees, scaled=${scaled}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", deck(gradient(angle * 60000, undefined, scaled), "rect", {width, height}));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const raster = decodePngImage(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).renderToPng({scale: 1}));
    const blue = (x: number, y: number) => raster.data[(y * raster.width + x) * 4 + 2]!;
    const x = 72 + width / 2, y = 72 + height / 2;
    const dx = blue(x + 24, y) - blue(x, y), dy = blue(x, y + 24) - blue(x, y);
    // DrawingML's physical vector is (w*cos(angle), h*sin(angle)) when scaled.
    // Compare color derivatives, independently of the PDF shading endpoints.
    const slope = (scaled ? height / width : 1) * (angle === 45 ? 1 : 1 / Math.sqrt(3));
    assert.ok(dx > 0 && dy > 0, `positive authored direction: dx=${dx}, dy=${dy}`);
    assert.ok(Math.abs(dy - slope * dx) <= 3, `dx=${dx}, dy=${dy}, expected dy/dx=${slope}`);
  } finally { await fs.destroy(); }
});

for (const [flipH, flipV, rotation, slope, signX] of [
  [true, false, 0, -1 / 3, -1],
  [false, true, 0, -1 / 3, 1],
  [true, true, 0, 1 / 3, -1],
  [false, false, 5400000, -3, -1],
  [true, false, 5400000, 3, -1]
] as const) it(`transforms the scaled gradient with flipH=${flipH}, flipV=${flipV}, rotation=${rotation}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", deck(gradient(2700000), "rect", {width: 288, height: 96, flipH, flipV, rotation}));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const raster = decodePngImage(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).renderToPng({scale: 1}));
    const blue = (x: number, y: number) => raster.data[(y * raster.width + x) * 4 + 2]!;
    const dx = blue(240, 120) - blue(216, 120), dy = blue(216, 144) - blue(216, 120);
    assert.ok(dx * signX > 0, `transformed x direction: ${dx}`);
    assert.ok(Math.abs(dy - slope * dx) <= 3, `dx=${dx}, dy=${dy}, expected dy/dx=${slope}`);
  } finally { await fs.destroy(); }
});

it("clips gradients to the rotated shape while keeping text readable", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", deck(gradient(), "ellipse", {rotation: 5400000}));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0), raster = decodePngImage(page.renderToPng({scale: 1}));
    const pixel = (x: number, y: number) => [...raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
    assert.ok(pixel(216, 20)[0]! > 220 && pixel(216, 20)[2]! < 35);
    assert.ok(pixel(216, 270)[2]! > 220 && pixel(216, 270)[0]! < 35);
    assert.deepEqual(pixel(150, 10), [255, 255, 255], "ellipse clip excludes the rotated bounding-box corner");
    assert.ok(page.extractText().includes("Gradient"));
  } finally { await fs.destroy(); }
});

// DrawingML gradient contract: paths run from the boundary (stop 0) toward
// fillToRect (stop 1), repeated positions create a hard transition, and tileRect
// places the repeating tile relative to the shape. Assert rendered pixels.
for (const [name, fill, geometry, options, points] of [
  ["theme and luminance", gradient(0, [[0, '<a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr>'], [100000, "0000FF"]]), "rect", {}, [[90,170,[120,0,16]]]],
  ["alpha", gradient(0, [[0, '<a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr>'], [100000, '<a:srgbClr val="0000FF"><a:alpha val="50000"/></a:srgbClr>']]), "rect", {}, [[216,170,[191,127,191]]]],
  ["varying alpha", gradient(0, [[0, '<a:srgbClr val="FF0000"><a:alpha val="0"/></a:srgbClr>'], [100000, "0000FF"]]), "rect", {}, [[216,170,[191,127,191]]]],
  ["repeated stops", gradient(0, [[0,"FF0000"],[50000,"FF0000"],[50000,"0000FF"],[100000,"0000FF"]]), "rect", {}, [[210,170,[255,0,0]],[222,170,[0,0,255]]]],
  ["coincident stops", gradient(0, [[0,"FF0000"],[0,"0000FF"]]), "rect", {}, [[216,170,[0,0,255]]]],
  ["interior coincident stops", gradient(0, [[50000,"FF0000"],[50000,"0000FF"]]), "rect", {}, [[210,170,[255,0,0]],[222,170,[0,0,255]]]],
  ["last repeated stop", gradient(0, [[0,"FF0000"],[50000,"FF0000"],[50000,"0000FF"]]), "rect", {}, [[210,170,[255,0,0]],[222,170,[0,0,255]]]],
  ["first repeated stop", gradient(0, [[50000,"FF0000"],[50000,"0000FF"],[100000,"0000FF"]]), "rect", {}, [[210,170,[255,0,0]],[222,170,[0,0,255]]]],
  ["circle path", gradient().replace('<a:lin ang="0" scaled="1"/>','<a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>'), "ellipse", {}, [[216,144,[0,0,255]],[216,180,[128,0,128]]]],
  ["rectangle path", gradient().replace('<a:lin ang="0" scaled="1"/>','<a:path path="rect"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>'), "rect", {}, [[288,180,[128,0,128]]]],
  ["shape path", gradient().replace('<a:lin ang="0" scaled="1"/>','<a:path path="shape"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>'), "diamond", {}, [[252,162,[128,0,128]]]],
  ["tile rectangle", gradient().replace('</a:gradFill>','<a:tileRect l="25000" r="25000"/></a:gradFill>'), "rect", {}, [[162,170,[223,0,32]],[270,170,[32,0,223]]]],
  ["flipped tiles", gradient().replace('<a:gradFill>','<a:gradFill flip="x">').replace('</a:gradFill>','<a:tileRect r="50000"/></a:gradFill>'), "rect", {}, [[108,170,[191,0,64]],[324,170,[191,0,64]]]],
  ["fixed direction", gradient().replace('<a:gradFill>','<a:gradFill rotWithShape="0">'), "rect", {rotation:5400000}, [[180,144,[191,0,64]],[252,144,[64,0,191]]]],
  ["star geometry", gradient(), "star5", {}, [[216,144,[128,0,127]],[80,80,[255,255,255]]]]
] as const) it(`renders ${name} without dropping the gradient`, async () => {
  const fs = createMemoryFuseFileSystem(), input = deck(fill, geometry, options);
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    const raster = decodePngImage(page.renderToPng({scale:1}));
    for (const [x,y,expected] of points) {
      const actual = [...raster.data.subarray((y*raster.width+x)*4,(y*raster.width+x)*4+3)];
      assert.ok(actual.every((value, channel) => Math.abs(value-expected[channel]!) <= 5), `${name}: ${actual} != ${expected}`);
    }
    assert.ok(page.extractText().includes("Gradient"));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await fs.destroy(); }
});

for (const [name, fill, geometry] of [
  ["path without stops", '<a:gradFill><a:gsLst/><a:path path="circle"/></a:gradFill>'],
  ["theme color with only one stop", '<a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="accent1"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>'],
  ["alpha transform with only one stop", '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>'],
  ["unknown path", gradient().replace('<a:lin ang="0" scaled="1"/>', '<a:path path="invalid"/>')],
  ["collapsed tile", gradient().replace('</a:gradFill>', '<a:tileRect l="50000" r="50000"/></a:gradFill>')],
  ["invalid opacity", gradient(0, [[0, '<a:srgbClr val="FF0000"><a:alpha val="100001"/></a:srgbClr>'], [100000,"0000FF"]])],
  ["unknown theme slot", gradient(0, [[0, '<a:schemeClr val="missing"/>'], [100000,"0000FF"]])],
  ["invalid flip", gradient().replace('<a:gradFill>', '<a:gradFill flip="invalid">')],
  ["missing stops", gradient(0, [])],
  ["one stop", gradient(0, [[0, "FF0000"]])],
  ["reversed stops", gradient(0, [[100000, "FF0000"], [0, "0000FF"]])],
  ["invalid position", gradient(0, [[0, "FF0000"], [100001, "0000FF"]])],
  ["invalid color", gradient(0, [[0, "GG0000"], [100000, "0000FF"]])],
  ["invalid angle", gradient(21600000)],
  ["oversized attribute", gradient(1e30)]
]) it(`rejects ${name} without publishing a misleading PDF`, async () => {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), input = deck(fill!, geometry);
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.notEqual(result.exitCode, 0);
    assert.ok(diagnostic.includes("PPTX gradient"), diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await fs.destroy(); }
});

for (const sampled of [false, true])
for (const mode of ["cancel", "budget"] as const) it(`keeps ${sampled ? "sampled" : "vector"} gradient output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  const input = deck(sampled ? gradient().replace('<a:lin ang="0" scaled="1"/>','<a:path path="circle"/>') : gradient());
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel gradient publication"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
