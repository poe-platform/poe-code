import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pptx-fill-satmod/${name}`, import.meta.url)));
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

// Recorded LibreOffice WASM 24.8.8.0.0 outputs, @matbee/libreoffice-converter 2.7.2.
for (const kind of ["direct", "scheme"]) for (const [amount, expected] of [
  [0, [128,128,128]], [50, [128,96,160]], [100, [128,64,192]]
] as const) it(`matches exact WASM saturation fill and pixels: ${kind} ${amount}`, async () => {
  const pdf = await convert(fixture(`${kind}-${amount}.pptx`));
  const reference = PdfDocument.load(fixture(`${kind}-${amount}-wasm.pdf`));
  assert.equal(pdf.pageCount, reference.pageCount);
  assert.equal(pdf.extractText(), reference.extractText());
  const page = pdf.getPage(0), referencePage = reference.getPage(0);
  assert.equal(page.width, referencePage.width);
  assert.equal(page.height, referencePage.height);
  const display = page.evaluateDisplayList();
  assert.equal(display.images.length, 0);
  assert.equal(display.paths.length, 1);
  const shape = display.paths[0]!;
  for (const fill of [shape.fillColor!, referencePage.evaluateDisplayList().paths.at(-1)!.fillColor!])
    assert.deepEqual([fill.r,fill.g,fill.b].map(value => Math.round(value * 255)), expected);
  assert.equal(shape.strokeColor, undefined);
  assert.deepEqual(shape.segments, [{kind:"rect", x:72, y:396, width:144, height:72}]);
  for (const rendered of [page, referencePage]) {
    const pixels = decodePngImage(rendered.renderToPng({scale:1}));
    const at = (100 * pixels.width + 100) * 4;
    assert.deepEqual([...pixels.data.slice(at, at + 4)], [...expected,255]);
  }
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
  ['<a:satMod val="1"/>', [128,128,128]],
  ['<a:satMod val="99999"/>', [128,64,192]],
  ['<a:satMod val="50000"/><a:satMod val="50000"/>', [128,112,144]],
  ['<a:satMod val="200000"/>', [128,1,255]],
  ['<a:satMod val="2147483647"/>', [128,1,255]],
  ['<a:satMod val="200000"/><a:satMod val="50000"/>', [128,64,191]],
  ['<a:satMod val="50000"/><a:satMod val="200000"/>', [128,64,192]],
  ['<a:satMod val="50000"/><a:lumMod val="50000"/>', [64,48,80]],
  ['<a:lumMod val="50000"/><a:satMod val="50000"/>', [64,48,80]],
  ['<a:satMod val="50000"/><a:lumOff val="20000"/>', [179,160,198]],
  ['<a:lumOff val="20000"/><a:satMod val="50000"/>', [179,160,198]],
  ['<a:satMod val="50000"/><a:tint val="50000"/>', [204,197,214]],
  ['<a:tint val="50000"/><a:satMod val="50000"/>', [207,201,218]],
  ['<a:satMod val="50000"/><a:shade val="50000"/>', [94,71,118]],
  ['<a:shade val="50000"/><a:satMod val="50000"/>', [94,71,118]],
  ['<a:satMod val="50000"/><a:tint val="0"/>', [255,255,255]],
  ['<a:tint val="0"/><a:satMod val="50000"/>', [255,255,255]],
  ['<a:satMod val="50000"/><a:shade val="0"/>', [0,0,0]],
  ['<a:shade val="0"/><a:satMod val="50000"/>', [0,0,0]]
] as const) it(`retains ordered saturation transforms: ${transforms}`, async () => {
  const fill = (await convert(deck(transforms))).getPage(0).evaluateDisplayList().paths[0]!.fillColor!;
  assert.deepEqual([fill.r,fill.g,fill.b].map(value => Math.round(value * 255)), expected);
});

it("preserves alpha when reducing saturation", async () => {
  const page = (await convert(deck('<a:satMod val="50000"/><a:alpha val="50000"/>'))).getPage(0);
  const pixels = decodePngImage(page.renderToPng({scale:1}));
  const at = (100 * pixels.width + 100) * 4;
  for (const [channel, expected] of [192,176,208,255].entries())
    assert.ok(Math.abs(pixels.data[at + channel]! - expected) <= 1);
});

for (const mode of ["budget", "cancel"] as const) it(`keeps satMod output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel satMod conversion"));
    return backing.publish!(...args);
  }};
  const input = deck('<a:satMod val="50000"/>'), previous = encode("previous PDF");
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

for (const attributes of ['', 'val="-1"', 'val="2147483648"', 'val="0.5"', 'val="invalid"'])
  it(`rejects invalid saturation multiplier without replacing output: ${attributes}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = deck(`<a:satMod ${attributes}/>`), previous = encode("previous PDF");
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
