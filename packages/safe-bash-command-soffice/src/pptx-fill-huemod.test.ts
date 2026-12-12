import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pptx-fill-huemod/${name}`, import.meta.url)));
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
for (const kind of ["direct", "scheme"]) for (const [amount, expected] of [
  ["half", [64,192,96]], ["third", [128,192,64]], ["identity", [128,64,192]]
] as const) it(`matches exact WASM hue multiplier fill and pixels: ${kind} ${amount}`, async () => {
  const pdf = await convert(fixture(`${kind}-${amount}.pptx`));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(page.width, 720);
  assert.equal(page.height, 540);
  assert.equal(display.images.length, 0);
  assert.equal(display.paths.length, 1);
  const shape = display.paths[0]!, fill = shape.fillColor!;
  assert.deepEqual([fill.r,fill.g,fill.b].map(value => Math.round(value * 255)), expected);
  assert.equal(shape.strokeColor, undefined);
  assert.deepEqual(shape.segments, [{kind:"rect", x:72, y:396, width:144, height:72}]);
  const pixels = decodePngImage(page.renderToPng({scale:1}));
  const at = (100 * pixels.width + 100) * 4;
  assert.deepEqual([...pixels.data.slice(at, at + 4)], [...expected,255]);
});

const encode = (text: string) => new TextEncoder().encode(text);
function deck(transforms: string) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="8040C0">${transforms}</a:srgbClr></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}

// Integer HSL components and clamping follow LibreOffice color.cxx at
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1, including authored transform order.
for (const [transforms, expected] of [
  ['<a:hueMod val="0"/>', [192,64,64]],
  ['<a:hueMod val="100000"/>', [128,64,192]],
  ['<a:hueMod val="50000"/><a:hueMod val="50000"/>', [176,192,64]],
  ['<a:hueMod val="1"/><a:hueMod val="1000000000"/>', [192,122,64]],
  ['<a:hueMod val="200000"/>', [192,64,64]],
  ['<a:hueMod val="2147483647"/>', [192,64,64]],
  ['<a:hueMod val="200000"/><a:hueMod val="50000"/>', [64,192,192]],
  ['<a:hueMod val="50000"/><a:hueOff val="2700000"/>', [64,192,192]],
  ['<a:hueOff val="2700000"/><a:hueMod val="50000"/>', [64,192,144]],
  ['<a:hueMod val="50000"/><a:satMod val="50000"/>', [96,160,112]],
  ['<a:satMod val="50000"/><a:hueMod val="50000"/>', [96,160,112]],
  ['<a:hueMod val="50000"/><a:lumMod val="50000"/>', [32,96,48]],
  ['<a:lumMod val="50000"/><a:hueMod val="50000"/>', [32,96,48]],
  ['<a:hueMod val="50000"/><a:lumOff val="20000"/>', [141,217,160]],
  ['<a:lumOff val="20000"/><a:hueMod val="50000"/>', [141,217,160]]
] as const) it(`retains ordered hue multipliers: ${transforms}`, async () => {
  const fill = (await convert(deck(transforms))).getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([fill.r,fill.g,fill.b].map(value => Math.round(value * 255)), expected);
});

it("preserves alpha when multiplying hue", async () => {
  const page = (await convert(deck('<a:hueMod val="50000"/><a:alpha val="50000"/>'))).getPage(0);
  assert.equal(page.evaluateDisplayList().paths[0]!.fillAlpha, 0.5);
  const pixels = decodePngImage(page.renderToPng({scale:1}));
  const at = (100 * pixels.width + 100) * 4;
  for (const [channel, expected] of [160,224,176,255].entries())
    assert.ok(Math.abs(pixels.data[at + channel]! - expected) <= 1);
});

for (const mode of ["budget", "cancel"] as const) it(`keeps hueMod output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel hueMod conversion"));
    return backing.publish!(...args);
  }};
  const input = deck('<a:hueMod val="50000"/>'), previous = encode("previous PDF");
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

for (const attributes of ['', 'val=""', 'val=" "', 'val="NaN"', 'val="Infinity"', 'val="-1"', 'val="2147483648"', 'val="0.5"', 'val="invalid"'])
  it(`rejects invalid hue multiplier without replacing output: ${attributes}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = deck(`<a:hueMod ${attributes}/>`), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
      let stderr = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
        filesystem:fs, signal:new AbortController().signal,
        stdout:{async write() {}}, stderr:{async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("Invalid PPTX"));
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    } finally { await fs.destroy(); }
  });
