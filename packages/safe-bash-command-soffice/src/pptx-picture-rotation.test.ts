import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
function deck(rotation?: string) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation xmlns:p="p"><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:pic><p:blipFill><a:blip r:embed="image"/></p:blipFill><p:spPr><a:xfrm${rotation === undefined ? '' : ` rot="${rotation}"`}><a:off x="1828800" y="1828800"/><a:ext cx="1828800" cy="914400"/></a:xfrm></p:spPr></p:pic></p:sld>`),
    "ppt/slides/_rels/slide1.xml.rels": encode('<Relationships><Relationship Id="image" Target="../media/image.png"/></Relationships>'),
    "ppt/media/image.png": encodePng({width: 2, height: 2, data: Uint8Array.from(colors.flatMap(color => [...color, 255]))})
  });
}
async function convert(rotation?: string, input = deck(rotation)) {
  const fs = createMemoryFuseFileSystem(), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    const output = await readFuseFile(fs, "/input.pdf");
    if (result.exitCode) assert.deepEqual(output, previous);
    return {result, stderr, output};
  } finally { await fs.destroy(); }
}
for (const degrees of [0, 90, 180, 270, 37]) it(`rotates PPTX picture quadrants clockwise ${degrees} degrees about their center`, async () => {
  const {result, stderr, output} = await convert(String(degrees * 60000));
  assert.equal(result.exitCode, 0, stderr);
  const page = PdfDocument.load(output).getPage(0), images = page.evaluateDisplayList().images;
  assert.equal(images.length, 1);
  const [a,b,c,d,e,f] = images[0]!.matrix;
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.002, `${actual} != ${expected}`);
  near(e + (a + c) / 2, 216); near(f + (b + d) / 2, 360);
  near(Math.hypot(a,b), 144); near(Math.hypot(c,d), 72);
  const radians = degrees * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  for (const [index, color] of colors.entries()) {
    const dx = index % 2 === 0 ? -36 : 36, dy = index < 2 ? -18 : 18;
    const x = Math.floor(216 + dx * cos - dy * sin), y = Math.floor(180 + dx * sin + dy * cos);
    assert.deepEqual([...raster.data.slice((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)], color);
  }
  if (degrees === 90) { near(e, 180); near(f, 432); near(a, 0); near(b, -144); near(c, 72); near(d, 0); }
});
it("keeps omitted rotation identical to zero", async () => {
  assert.deepEqual((await convert()).output, (await convert("0")).output);
});
it("matches the supplied WASM fixture's rotated bounds and quadrant order", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pptx-picture-rotate.pptx", import.meta.url)));
  const {result, stderr, output} = await convert(undefined, input);
  assert.equal(result.exitCode, 0, stderr);
  const page = PdfDocument.load(output).getPage(0);
  assert.deepEqual(page.evaluateDisplayList().images[0]!.matrix, [0, -144, 72, 0, 180, 432]);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  for (const [index, [x, y]] of [[234, 144], [234, 216], [198, 144], [198, 216]].entries()) {
    const pixel = [...raster.data.slice((y! * raster.width + x!) * 4, (y! * raster.width + x!) * 4 + 3)];
    assert.deepEqual(pixel, colors[index]);
  }
});
for (const rotation of ["NaN", "1.5", "2147483648", "9".repeat(65)]) it(`rejects invalid PPTX picture angle ${rotation} atomically`, async () => {
  const {result} = await convert(rotation);
  assert.equal(result.exitCode, 1);
});
