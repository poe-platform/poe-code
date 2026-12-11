import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]];
const pixels = new Uint8Array(80 * 40 * 4);
for (let y = 0; y < 40; y++) for (let x = 0; x < 80; x++) pixels.set(colors[(y < 20 ? 0 : 2) + (x < 40 ? 0 : 1)]!, (y * 80 + x) * 4);
const media = encodePng({width: 80, height: 40, data: pixels.slice()});
function deck(attributes = "", crop = "") {
  const picture = (x: number, transform: string, rectangle: string) => `<p:pic><p:blipFill><a:blip r:embed="image"/>${rectangle}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm ${transform}><a:off x="${x * 12700}" y="1828800"/><a:ext cx="1828800" cy="914400"/></a:xfrm></p:spPr></p:pic>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation xmlns:p="p"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>' + picture(144, attributes, crop) + picture(360, "", "") + '<p:sp><p:spPr><a:xfrm><a:off x="1828800" y="4572000"/><a:ext cx="3657600" cy="914400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>CONTROL marker</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'),
    "ppt/slides/_rels/slide1.xml.rels": encode('<Relationships><Relationship Id="image" Target="../media/image.png"/></Relationships>'),
    "ppt/media/image.png": media
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/deck.pptx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/deck.pdf")).getPage(0);
  } finally { await fs.destroy(); }
}
function sample(raster: ReturnType<typeof decodePngImage>, x: number, y: number) {
  const offset = (y * raster.width + x) * 4;
  return [...raster.data.subarray(offset, offset + 4)];
}

it("reflects the attached PPTX picture within its original box", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pptx-picture-flip.pptx", import.meta.url)));
  const page = await convert(input), raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.equal(page.width, 720); assert.equal(page.height, 540);
  assert.deepEqual(page.evaluateDisplayList().images[0]!.matrix, [-144, 0, 0, 72, 288, 324]);
  for (const [x, y, color] of [[180, 162, 1], [252, 162, 0], [180, 198, 3], [252, 198, 2]] as const)
    assert.deepEqual(sample(raster, x, y), colors[color]);
});

for (const [attributes, horizontal, vertical] of [
  ["", false, false], ['flipH="0"', false, false], ['flipH="false"', false, false],
  ['flipH="1"', true, false], ['flipH="true"', true, false], ['flipH=" &#49; "', true, false],
  ['flipH="true" flipV="false"', true, false], ['flipH="1" flipV="0"', true, false],
  ['flipV="1"', false, true], ['flipV="true"', false, true], ['flipH="1" flipV="1"', true, true]
] as const) it(`honors independent picture reflection controls: ${attributes}`, async () => {
  const page = await convert(deck(attributes)), display = page.evaluateDisplayList();
  assert.equal(display.images.length, 2);
  const image = display.images[0]!;
  assert.deepEqual(image.matrix, [horizontal ? -144 : 144, 0, 0, vertical ? -72 : 72, horizontal ? 288 : 144, vertical ? 396 : 324]);
  assert.deepEqual(image.decodedRgba, pixels, "reflection changes placement, not source pixels");
  assert.deepEqual(display.images[1]!.matrix, [144, 0, 0, 72, 360, 324]);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  for (const [x, y, color] of [[180, 162, 0], [252, 162, 1], [180, 198, 2], [252, 198, 3]] as const)
    assert.deepEqual(sample(raster, x, y), colors[color ^ (horizontal ? 1 : 0) ^ (vertical ? 2 : 0)]);
});

for (const rotated of [false, true]) for (const cropped of [false, true])
it(`composes reflection with rotation=${rotated} and crop=${cropped}`, async () => {
  const control = (await convert(deck())).evaluateDisplayList();
  const page = await convert(deck(`flipH="1" rot="${rotated ? 5400000 : 0}"`, cropped ? '<a:srcRect l="25000"/>' : ""));
  const display = page.evaluateDisplayList(), image = display.images[0]!;
  assert.deepEqual(image.decodedRgba, pixels);
  assert.deepEqual(display.images[1], control.images[1], "neighboring picture keeps its placement and pixels");
  assert.deepEqual(display.glyphs, control.glyphs, "picture transforms and clipping do not leak into text");
  const expected = rotated ? [0, cropped ? 192 : 144, 72, 0, 180, cropped ? 240 : 288] : [cropped ? -192 : -144, 0, 0, 72, cropped ? 336 : 288, 324];
  for (const [index, value] of expected.entries()) assert.ok(Math.abs(image.matrix[index]! - value) < 0.001, `${image.matrix} differs from ${expected}`);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  if (rotated) {
    assert.deepEqual(sample(raster, 198, 187), colors[cropped ? 3 : 2]);
    assert.deepEqual(sample(raster, 234, 187), colors[cropped ? 1 : 0]);
    assert.deepEqual(sample(raster, 198, 234), colors[2]);
    assert.deepEqual(sample(raster, 234, 234), colors[0]);
    assert.deepEqual(sample(raster, 198, 100), [255, 255, 255, 255]);
    assert.deepEqual(sample(raster, 198, 260), [255, 255, 255, 255]);
  } else {
    assert.deepEqual(sample(raster, 223, 162), colors[cropped ? 1 : 0]);
    assert.deepEqual(sample(raster, 223, 198), colors[cropped ? 3 : 2]);
    assert.deepEqual(sample(raster, 270, 162), colors[0]);
    assert.deepEqual(sample(raster, 270, 198), colors[2]);
    assert.deepEqual(sample(raster, 136, 162), [255, 255, 255, 255]);
    assert.deepEqual(sample(raster, 296, 162), [255, 255, 255, 255]);
  }
});

for (const mode of ["invalid", "budget", "cancel"] as const) it(`keeps reflected conversion atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  const input = deck(mode === "invalid" ? 'flipH="yes"' : 'flipH="1" rot="5400000"', '<a:srcRect l="25000"/>');
  const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel reflected slide"));
    return fs.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/deck.pptx", input); await writeFuseFile(fs, "/deck.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (mode === "invalid") assert.equal((await pending).exitCode, 1);
    else await assert.rejects(pending);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["deck.pdf", "deck.pptx"]);
  } finally { await fs.destroy(); }
});
