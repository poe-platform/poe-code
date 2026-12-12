import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml } from "@poe-code/office-xml";
import { OfficeXml } from "./retained-office-xml.js";
import { pptxTextStyles } from "./pptx-text-styles.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pptx-fill-satoff/${name}`, import.meta.url)));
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
  ["neg", [128,89,167]], ["pos", [128,39,217]], ["zero", [128,64,192]]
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

it("preserves alpha when reducing saturation", async () => {
  const page = (await convert(deck('<a:satOff val="-20000"/><a:alpha val="50000"/>'))).getPage(0);
  const pixels = decodePngImage(page.renderToPng({scale:1}));
  const at = (100 * pixels.width + 100) * 4;
  for (const [channel, expected] of [192,172,211,255].entries())
    assert.ok(Math.abs(pixels.data[at + channel]! - expected) <= 1);
});

for (const mode of ["budget", "cancel"] as const) it(`keeps satOff output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel") controller.abort(new Error("cancel satOff conversion"));
    return backing.publish!(...args);
  }};
  const input = deck('<a:satOff val="50000"/>'), previous = encode("previous PDF");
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

for (const attributes of ['', 'val=""', 'val=" "', 'val="-100001"', 'val="100001"', 'val="0.5"', 'val="invalid"', 'val="NaN"', 'val="Infinity"', 'val="1e3"', 'val="0x10"', 'val="--1"'])
  it(`rejects invalid saturation offset without replacing output: ${attributes}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = deck(`<a:satOff ${attributes}/>`), previous = encode("previous PDF");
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

// Fixed expectations from the integer HSL and gamma rules in LibreOffice color.cxx
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Keep the state between transforms:
// clamping and gamma transitions make reordering or rounding after each step wrong.
const orderedColors = [
  ['<a:satOff val="-100000"/>', [128, 128, 128]],
  ['<a:satOff val="-20000"/>', [128, 89, 167]],
  ['<a:satOff val="0"/>', [128, 64, 192]],
  ['<a:satOff val="20000"/>', [128, 39, 217]],
  ['<a:satOff val="100000"/>', [128, 1, 255]],
  ['<a:satOff val="20000"/><a:satOff val="-20000"/>', [128, 64, 192]],
  ['<a:satOff val="100000"/><a:satOff val="-20000"/>', [128, 26, 230]],
  ['<a:satOff val="-100000"/><a:satOff val="20000"/>', [128, 103, 153]],
  ['<a:satOff val="20000"/><a:satMod val="50000"/>', [128, 83, 173]],
  ['<a:satMod val="50000"/><a:satOff val="20000"/>', [128, 71, 185]],
  ['<a:satOff val="20000"/><a:lumMod val="50000"/>', [64, 19, 109]],
  ['<a:lumMod val="50000"/><a:satOff val="20000"/>', [64, 19, 109]],
  ['<a:satOff val="20000"/><a:lumOff val="20000"/>', [179, 126, 232]],
  ['<a:lumOff val="20000"/><a:satOff val="20000"/>', [179, 126, 232]],
  ['<a:satOff val="20000"/><a:hueOff val="2700000"/>', [217, 39, 173]],
  ['<a:hueOff val="2700000"/><a:satOff val="20000"/>', [217, 39, 173]],
  ['<a:satOff val="20000"/><a:tint val="50000"/>', [204, 189, 236]],
  ['<a:tint val="50000"/><a:satOff val="20000"/>', [201, 183, 235]],
  ['<a:satOff val="20000"/><a:shade val="50000"/>', [94, 28, 160]],
  ['<a:shade val="50000"/><a:satOff val="20000"/>', [94, 28, 161]],
  ['<a:satOff val="20000"/><a:lumOff val="-100000"/>', [0, 0, 0]],
  ['<a:lumOff val="-100000"/><a:satOff val="20000"/>', [0, 0, 0]],
  ['<a:lumOff val="-100000"/><a:satOff val="20000"/><a:lumOff val="50000"/>', [128, 102, 153]],
  ['<a:satOff val="20000"/><a:lumOff val="-100000"/><a:lumOff val="50000"/>', [128, 128, 128]],
  ['<a:satOff val="20000"/><a:tint val="50000"/><a:satOff val="-20000"/>', [207, 197, 227]],
  ['<a:satOff val="20000"/><a:shade val="50000"/><a:satOff val="-20000"/>', [94, 47, 141]],
  ['<a:satOff val=" +20000 "/>', [128, 39, 217]]
] as const;

for (const kind of ["srgbClr", "sysClr"]) it(`retains signed saturation offsets and transform order in ${kind}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd:"/", env:{}, signal}, 1);
  const attribute = kind === "sysClr" ? 'val="windowText" lastClr' : 'val';
  const xml = await openRetainedXml(toByteSource('<a:colors xmlns:a="a">' + orderedColors.map(([transforms]) =>
    `<a:${kind} ${attribute}="8040C0">${transforms}</a:${kind}>`).join('') + '</a:colors>'),
  {signal, workingStorage:{fs, directory:"/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const styles = await pptxTextStyles(indexed, undefined, undefined, undefined, undefined);
    let count = 0;
    for await (const paint of indexed.elements(0, indexed.count, [kind])) {
      const [transforms, expected] = orderedColors[count++]!;
      const color = await styles.paintColor(indexed, paint);
      assert.notEqual(color, undefined);
      assert.deepEqual([color! >>> 16, (color! >>> 8) & 255, color! & 255], expected, transforms);
    }
    assert.equal(count, orderedColors.length);
  } finally { await xml.close(); await storage.close(); await fs.destroy(); }
});
