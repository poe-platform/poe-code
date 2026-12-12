import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odp-ellipse/${name}`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function redPixels(pdf: PdfDocument) {
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 1}));
  const pixels = new Set<number>();
  for (let i = 0; i < raster.data.length; i += 4)
    if (raster.data[i] === 255 && raster.data[i + 1] === 0 && raster.data[i + 2] === 0) pixels.add(i / 4);
  return {pixels, width: raster.width};
}
it("matches the authored ellipse contour and bounds from LibreOffice WASM", async () => {
  const pdf = await convert(fixture("ellipse.odp"));
  const reference = PdfDocument.load(fixture("wasm.pdf"));
  assert.deepEqual(pdf.extractPages().map(p => [p.width, p.height]), [[720, 540]]);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "SLIDE 1 marker");
  const actual = redPixels(pdf), expected = redPixels(reference);
  assert.ok(actual.pixels.size > 7800, `red pixels: ${actual.pixels.size}`);
  const difference = [...actual.pixels].filter(p => !expected.pixels.has(p)).length + [...expected.pixels].filter(p => !actual.pixels.has(p)).length;
  assert.ok(difference < 144, `contour differs at ${difference} pixels`);
  const xs = [...actual.pixels].map(p => p % actual.width), ys = [...actual.pixels].map(p => Math.floor(p / actual.width));
  assert.deepEqual([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], [72, 72, 215, 143]);
  assert.equal(redPixels(await convert(fixture("control.odp"))).pixels.size, 0);
});
for (const fill of ["solid", "none"]) it(`renders an inherited circle fill (${fill}) without moving adjacent text`, async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text"><office:automatic-styles><style:style style:name="Parent" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"/></style:style><style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties draw:fill="${fill}"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:ellipse draw:style-name="Child" svg:x="72pt" svg:y="72pt" svg:width="72pt" svg:height="72pt"/><draw:frame svg:x="200pt" svg:y="200pt" svg:width="200pt" svg:height="100pt"><draw:text-box><text:p>Other object</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
  const pdf = await convert(input), {pixels, width} = redPixels(pdf);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Other object");
  assert.equal(pixels.has(108 * width + 108), fill === "solid");
  assert.equal(pixels.has(72 * width + 72), false);
  assert.ok(fill === "none" ? pixels.size === 0 : Math.abs(pixels.size - Math.PI * 36 * 36) < 144, `circle pixels: ${pixels.size}`);
});

for (const mode of ["cancel", "budget"] as const) it(`keeps ellipse output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture("ellipse.odp"), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

for (const name of ["stroke", "outline"]) it(`retains the ${name} ellipse outline from the recorded WASM conversion`, async () => {
  const pdf = await convert(fixture(`${name}.odp`));
  const reference = PdfDocument.load(fixture(`${name}-wasm.pdf`));
  const display = pdf.getPage(0).evaluateDisplayList();
  const paths = display.paths.filter(path => path.strokeColor);
  const expected = reference.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.strokeColor, expected.strokeColor);
  assert.ok(Math.abs(paths[0]!.strokeWidth! - expected.strokeWidth!) < 0.02);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "SLIDE 1 marker");
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 2}));
  const oracle = decodePngImage(reference.getPage(0).renderToPng({scale: 2}));
  let blue = 0, difference = 0;
  for (let i = 0; i < raster.data.length; i += 4) {
    const actual = raster.data[i]! < 100 && raster.data[i + 1]! < 100 && raster.data[i + 2]! > 200;
    const expected = oracle.data[i]! < 100 && oracle.data[i + 1]! < 100 && oracle.data[i + 2]! > 200;
    if (actual) blue++;
    if (actual !== expected) difference++;
  }
  assert.ok(blue > 2000, `blue pixels: ${blue}`);
  assert.ok(difference < 200, `outline differs at ${difference} pixels`);
  assert.equal(redPixels(pdf).pixels.size > 7000, name === "stroke");
});

for (const override of ["", 'svg:stroke-color="#00ff00" svg:stroke-width="4pt"', 'draw:stroke="none"'])
it(`retains inherited ellipse strokes with direct overrides: ${override}`, async () => {
  const pdf = await convert(createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Parent" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt"/></style:style><style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties ${override}/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:ellipse draw:style-name="Child" svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="72pt"/></draw:page></office:presentation></office:body></office:document-content>`)}));
  const paths = pdf.getPage(0).evaluateDisplayList().paths;
  if (override.includes("none")) assert.equal(paths.length, 0);
  else {
    assert.equal(paths.length, 1);
    assert.deepEqual(paths[0]!.strokeColor, override ? {r: 0, g: 1, b: 0} : {r: 0, g: 0, b: 1});
    assert.equal(paths[0]!.strokeWidth, override ? 4 : 2);
    assert.equal(paths[0]!.segments.filter(segment => segment.kind === "cubic").length, 4);
  }
});
