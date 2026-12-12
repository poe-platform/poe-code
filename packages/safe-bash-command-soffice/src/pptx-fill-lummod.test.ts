import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command:"soffice", cwd:"/", env:{}, fs, signal:new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]), stdin:toByteSource(""),
      stdout:{async write() {}}, stderr:{async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Supplied outputs from LibreOffice WASM 24.8.8.0.0 (converter 2.7.2).
for (const kind of ["scheme", "direct"]) for (const transform of ["plain", "lummod", "alpha"])
  it(`matches WASM shape fill and pixels: ${kind} ${transform}`, async () => {
    const name = `pptx-fill-transform-${kind}-${transform}`;
    const pdf = await convert(fixture(`${name}.pptx`));
    const reference = PdfDocument.load(fixture(`${name}-wasm.pdf`));
    assert.equal(pdf.pageCount, reference.pageCount);
    assert.equal(pdf.extractText(), reference.extractText());
    const page = pdf.getPage(0), expectedPage = reference.getPage(0);
    assert.equal(page.width, expectedPage.width);
    assert.equal(page.height, expectedPage.height);
    const display = page.evaluateDisplayList(), expected = expectedPage.evaluateDisplayList();
    assert.equal(display.images.length, 0);
    assert.equal(display.paths.length, 1);
    const shape = display.paths[0]!;
    for (const channel of ["r", "g", "b"] as const)
      assert.ok(Math.abs(shape.fillColor![channel] - expected.paths.at(-1)!.fillColor![channel]) * 255 <= 1);
    assert.equal(shape.strokeColor, undefined);
    assert.deepEqual(shape.segments, [{kind:"rect", x:72, y:396, width:144, height:72}]);
    const actualPixels = decodePngImage(page.renderToPng({scale:1})), expectedPixels = decodePngImage(expectedPage.renderToPng({scale:1}));
    const at = (100 * actualPixels.width + 100) * 4;
    for (let channel = 0; channel < 4; channel++)
      assert.ok(Math.abs(actualPixels.data[at + channel]! - expectedPixels.data[at + channel]!) <= 1);
  });

const encode = (text: string) => new TextEncoder().encode(text);
function deck(transforms: (number | string)[], color = "8040C0") {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="${color}">${transforms.map(value => typeof value === "string" ? value : `<a:lumMod val="${value}"/>`).join("")}</a:srgbClr></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}

for (const [transforms, expected] of [
  [[], [128,64,192]], [[0], [0,0,0]], [[100000], [128,64,192]],
  [[1], [0,0,0]], [[99999], [128,64,192]], [[50000], [64,32,96]],
  [[50000,50000], [32,16,48]], [[200000], [255,255,255]],
  [[200000,50000], [128,128,128]],
  [['<a:tint val="0"/>',50000], [128,128,128]],
  [[50000,'<a:tint val="0"/>'], [255,255,255]]
] as const) it(`applies luminance boundaries and repeated transforms: ${transforms}`, async () => {
  const pdf = await convert(deck([...transforms]));
  const color = pdf.getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([color.r,color.g,color.b].map(value => Math.round(value * 255)), expected);
});

for (const [color, expected] of [
  ["FF0000", [128,0,0]], ["00FF00", [0,128,0]], ["0000FF", [0,0,128]],
  ["808080", [64,64,64]], ["FFFFFF", [128,128,128]], ["000000", [0,0,0]]
] as const) it(`multiplies luminance of ${color}`, async () => {
  const pdf = await convert(deck([50000], color));
  const fill = pdf.getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([fill.r,fill.g,fill.b].map(value => Math.round(value * 255)), expected);
});

for (const mode of ["budget", "cancel"] as const) it(`keeps lumMod output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel lumMod conversion"));
    return backing.publish!(...args);
  }};
  const input = deck([50000]), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem:fs, signal:controller.signal, limits:mode === "budget" ? {maxOutputBytes:8} : {},
      stdout:{async write() {}}, stderr:{async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
  } finally { await backing.destroy(); }
});
