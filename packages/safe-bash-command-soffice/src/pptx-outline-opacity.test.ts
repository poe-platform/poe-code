import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

function deck(alpha: number | undefined, filled: boolean, grouped = false) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const shape = (x: number, opacity: number | undefined) => `<p:sp><p:spPr><a:xfrm><a:off x="${x * 12700}" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/>${filled ? '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>' : '<a:noFill/>'}<a:ln w="25400"><a:solidFill><a:srgbClr val="0000FF">${opacity === undefined ? '' : `<a:alpha val="${opacity}"/>`}</a:srgbClr></a:solidFill></a:ln></p:spPr></p:sp>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${grouped ? '<p:grpSp><p:grpSpPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="9144000" cy="6858000"/><a:chOff x="0" y="0"/><a:chExt cx="9144000" cy="6858000"/></a:xfrm></p:grpSpPr>' : ''}${shape(72, alpha)}${grouped ? '</p:grpSp>' : ''}${shape(400, undefined)}</p:spTree></p:cSld></p:sld>`)
  });
}

for (const route of ["command", "file"] as const) for (const filled of [true, false])
// Effective alpha recorded from LibreOffice WASM 24.8.8 PDF output.
for (const [alpha, opacity] of [[undefined, 1], [0, 0], [499, 0], [500, 0],
  [10000, 0.1], [24999, 0.26], [25000, 0.26], [25001, 0.26],
  [33333, 0.33], [50000, 0.5], [66667, 0.68], [75000, 0.75], [99500, 0.99], [100000, 1]] as const)
it(`composites outline alpha ${alpha} independently of fill=${filled} (${route})`, async () => {
  const input = deck(alpha, filled), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    const paths = page.evaluateDisplayList().paths, outlines = paths.filter(path => path.strokeColor);
    assert.equal(outlines.length, opacity === 0 ? 1 : 2);
    if (opacity !== 0) {
      assert.equal(outlines[0]!.strokeAlpha, opacity);
      assert.deepEqual(outlines[0]!.strokeColor, {r: 0, g: 0, b: 1});
      assert.equal(outlines[0]!.strokeWidth, 2);
      assert.deepEqual(outlines[0]!.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
    }
    if (filled && opacity > 0 && opacity < 1) {
      const fill = paths.find(path => path.fillColor?.r === 1)!;
      assert.ok(fill);
      assert.notEqual(fill, outlines[0], "PDF must paint the fill before the translucent stroke as separate objects");
      assert.equal(fill.strokeColor, undefined);
      assert.equal(outlines[0]!.fillColor, undefined);
      assert.deepEqual(fill.segments, outlines[0]!.segments);
      assert.ok(paths.indexOf(fill) < paths.indexOf(outlines[0]!));
      assert.equal(fill.fillAlpha, 1);
    }
    const raster = decodePngImage(page.renderToPng({scale: 2}));
    const pixel = (x: number, y: number) => [...raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
    // Interior half of the two-point stroke. Recorded WASM 50% pixels are
    // (128,0,127) over red and (128,128,255) over white; allow byte rounding.
    const expected = [255 * (1 - opacity), filled ? 0 : 255 * (1 - opacity), filled ? 255 * opacity : 255];
    const actual = pixel(145, 200);
    expected.forEach((value, channel) => assert.ok(Math.abs(actual[channel]! - value) <= 1, `${actual} != ${expected}`));
    assert.deepEqual(pixel(200, 200), filled ? [255, 0, 0] : [255, 255, 255], "fill remains independent");
    assert.deepEqual(pixel(801, 200), [0, 0, 255], "opacity does not leak to the following shape");
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await fs.destroy(); }
});

it("keeps half-opacity outline and opaque fill together through group rotation", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", deck(50000, true, true));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const page = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
    const paths = page.evaluateDisplayList().paths;
    const path = paths.find(path => path.strokeColor)!;
    assert.equal(path.strokeAlpha, 0.5);
    assert.equal(paths[0]!.fillAlpha, 1);
    assert.equal(paths[0]!.strokeColor, undefined);
    assert.equal(path.fillColor, undefined);
    assert.deepEqual(paths[0]!.segments, path.segments);
    assert.equal(path.strokeWidth, 2);
    assert.deepEqual(path.segments, [{kind: "move", x: 486, y: 558}, {kind: "line", x: 486, y: 414}, {kind: "line", x: 558, y: 414}, {kind: "line", x: 558, y: 558}, {kind: "close"}]);
  } finally { await fs.destroy(); }
});

for (const mode of ["cancel", "budget", "invalid"] as const) it(`keeps translucent outline conversion atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  const input = deck(mode === "invalid" ? 100001 : 50000, true);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel translucent outline"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    if (mode === "invalid") {
      assert.notEqual((await conversion).exitCode, 0);
      assert.ok(diagnostic.includes("Invalid PPTX outline alpha"));
    } else await assert.rejects(conversion);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
