import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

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

// Exact RGB recorded from LibreOffice WASM 24.8.8.0.0, converter 2.7.2.
for (const kind of ["direct", "scheme"]) for (const [offset, expected] of [
  [2700000, [192,64,160]], [-5400000, [64,192,192]], [0, [128,64,192]]
] as const) it(`applies signed hue offset to ${kind} fill: ${offset}`, async () => {
  const name = offset === 0 ? `shape-fill-adj-${kind}-hueoff0` : `fill-hue-reduced-${kind}-${offset}`;
  const pdf = await convert(fixture(`hue-offset/${name}.pptx`));
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(display.images.length, 0);
  assert.equal(display.paths.length, 1);
  const shape = display.paths[0]!, fill = shape.fillColor!;
  assert.deepEqual([fill.r,fill.g,fill.b].map(value => Math.round(value * 255)), expected);
  assert.equal(shape.strokeColor, undefined);
  assert.deepEqual(shape.segments, [{kind:"rect", x:72, y:396, width:144, height:72}]);
  const pixels = decodePngImage(page.renderToPng({scale:1}));
  const at = (100 * pixels.width + 100) * 4;
  assert.deepEqual(Array.from(pixels.data.slice(at, at + 4)), [...expected,255]);
});

const encode = (text: string) => new TextEncoder().encode(text);
function deck(transforms: string, color = "8040C0") {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="${color}">${transforms}</a:srgbClr></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}

it("retains hue offsets in authored order across shade and preserves opacity", async () => {
  const hue = '<a:hueOff val="2700000"/>', shade = '<a:shade val="50000"/>', alpha = '<a:alpha val="50000"/>';
  const before = (await convert(deck(hue + shade + alpha))).getPage(0).evaluateDisplayList().paths[0]!;
  const control = (await convert(deck(shade + alpha, "C040A0"))).getPage(0).evaluateDisplayList().paths[0]!;
  const after = (await convert(deck(shade + hue + alpha))).getPage(0).evaluateDisplayList().paths[0]!;
  assert.deepEqual(before.fillColor, control.fillColor);
  assert.notDeepEqual(after.fillColor, before.fillColor);
  assert.equal(before.fillAlpha, 0.5);
  assert.equal(after.fillAlpha, 0.5);
  assert.deepEqual(before.segments, control.segments);
  assert.deepEqual(after.segments, control.segments);
});

it("retains repeated signed offsets and luminance in HSL", async () => {
  const pdf = await convert(deck('<a:hueOff val="2700000"/><a:lumMod val="50000"/><a:hueOff val="-8100000"/>'));
  const fill = pdf.getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([fill.r,fill.g,fill.b].map(value => Math.round(value * 255)), [32,96,96]);
});
