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
for (const kind of ["scheme", "direct"]) for (const transform of ["plain", "tint", "shade", "lumoff", "alpha"])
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
function deck(transforms: string) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="8040C0">${transforms}</a:srgbClr></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}

for (const [transforms, expected] of [
  [[], [128,64,192]], [[0], [255,255,255]], [[100000], [127,64,191]],
  [[1], [255,255,255]], [[99999], [127,64,191]], [[50000], [204,192,226]],
  [[50000,50000], [231,226,241]],
  [[94795,46488], [211,200,230]], [[46488,94795], [211,200,229]]
] as const) it(`applies tint boundaries and repeated transforms: ${transforms}`, async () => {
  const pdf = await convert(deck(transforms.map(value => `<a:tint val="${value}"/>`).join("")));
  const color = pdf.getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([color.r,color.g,color.b].map(value => Math.round(value * 255)), expected);
});

// Expected integer components follow the pinned LibreOffice color.cxx arithmetic.
for (const [transforms, expected] of [
  ['<a:shade val="0"/>', [0,0,0]], ['<a:shade val="1"/>', [0,0,0]],
  ['<a:shade val="50000"/>', [94,47,142]],
  ['<a:shade val="99999"/>', [127,63,191]], ['<a:shade val="100000"/>', [127,64,191]],
  ['<a:shade val="50000"/><a:shade val="50000"/>', [70,35,105]],
  ['<a:shade val="50000"/><a:tint val="50000"/>', [196,190,208]],
  ['<a:tint val="50000"/><a:shade val="50000"/>', [151,142,167]]
] as const) it(`applies shade boundaries and authored transform order: ${transforms}`, async () => {
  const pdf = await convert(deck(transforms));
  const color = pdf.getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([color.r,color.g,color.b].map(value => Math.round(value * 255)), expected);
});

for (const transform of ["tint", "shade", "lumOff"]) for (const mode of ["budget", "cancel"] as const)
  it(`keeps ${transform} output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error(`cancel ${transform} conversion`));
    return backing.publish!(...args);
  }};
  const input = deck(`<a:${transform} val="50000"/>`), previous = encode("previous PDF");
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

for (const attributes of ['', 'val="-1"', 'val="100001"', 'val="0.5"', 'val="invalid"', `val="${"1".repeat(65)}"`])
  it(`rejects invalid or oversized shade without replacing output: ${attributes}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = deck(`<a:shade ${attributes}/>`), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
      let stderr = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
        filesystem:fs, signal:new AbortController().signal,
        stdout:{async write() {}}, stderr:{async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /Invalid PPTX/);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    } finally { await fs.destroy(); }
  });

for (const [transforms, expected] of [
  ['<a:lumOff val="0"/>', [128,64,192]],
  ['<a:lumMod val="50000"/><a:lumOff val="20000"/>', [115,57,173]],
  ['<a:lumOff val="20000"/><a:lumMod val="50000"/>', [89,44,135]],
  ['<a:lumOff val="1"/>', [128,64,192]],
  ['<a:lumOff val="20000"/>', [179,141,217]],
  ['<a:lumOff val="-20000"/>', [77,38,116]],
  ['<a:lumOff val="100000"/>', [255,255,255]],
  ['<a:lumOff val="99999"/>', [255,255,255]],
  ['<a:lumOff val="-100000"/>', [0,0,0]],
  ['<a:lumOff val="-99999"/>', [0,0,0]],
  ['<a:lumOff val="10000"/><a:lumOff val="10000"/>', [179,141,217]],
  ['<a:lumOff val="100"/><a:lumOff val="100"/>', [129,65,192]],
  ['<a:lumOff val="20000"/><a:lumOff val="-20000"/>', [128,64,192]],
  ['<a:lumOff val="100000"/><a:lumOff val="-50000"/>', [128,128,128]],
  ['<a:lumOff val="-100000"/><a:lumOff val="50000"/>', [128,128,128]],
  ['<a:tint val="0"/><a:lumOff val="-50000"/>', [128,128,128]],
  ['<a:lumOff val="-50000"/><a:tint val="0"/>', [255,255,255]],
  ['<a:shade val="0"/><a:lumOff val="50000"/>', [128,128,128]],
  ['<a:lumOff val="50000"/><a:shade val="0"/>', [0,0,0]]
] as const) it(`applies luminance offset boundaries and authored transform order: ${transforms}`, async () => {
  const pdf = await convert(deck(transforms));
  const color = pdf.getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([color.r,color.g,color.b].map(value => Math.round(value * 255)), expected);
});

for (const attributes of ['', 'val="-100001"', 'val="100001"', 'val="0.5"', 'val="invalid"', `val="${"1".repeat(65)}"`])
  it(`rejects invalid or oversized luminance offset without replacing output: ${attributes}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = deck(`<a:lumOff ${attributes}/>`), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
      let stderr = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
        filesystem:fs, signal:new AbortController().signal,
        stdout:{async write() {}}, stderr:{async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /Invalid PPTX/);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    } finally { await fs.destroy(); }
  });
