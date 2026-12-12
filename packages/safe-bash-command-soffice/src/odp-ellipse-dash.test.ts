import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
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
function sample(raster: ReturnType<typeof decodePngImage>, x: number, y: number) {
  const offset = (Math.floor(y) * raster.width + Math.floor(x)) * 4;
  return [...raster.data.subarray(offset, offset + 3)];
}
// Recorded LibreOffice WASM 24.8.8.0.0 controls. Its hundredth-mm rounding
// gives [7.99357, 3.99678] and [2.01256, 3.99678]; authored points are exact here.
for (const [name, dash] of [["solid", []], ["dash", [8, 4]], ["dot", [2, 4]], ["inherited", [8, 4]]] as const)
it(`paints the recorded ODP ${name} ellipse with its named pattern`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-dash/${name}.odp`, import.meta.url))));
  const page = pdf.getPage(0), paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  assert.equal(paths.length, 1);
  const line = paths[0]!;
  assert.equal(line.segments.filter(segment => segment.kind === "cubic").length, 4);
  assert.deepEqual(line.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(line.strokeWidth, 2);
  const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-dash/${name}-wasm.pdf`, import.meta.url))));
  const raster = decodePngImage(page.renderToPng({scale: 4}));
  const oracle = decodePngImage(reference.getPage(0).renderToPng({scale: 4}));
  let blue = 0, difference = 0, expectedBlue = 0;
  const isBlue = (data: Uint8Array, i: number) => data[i]! < 100 && data[i + 1]! < 100 && data[i + 2]! > 200;
  // Hundredth-mm rounding accumulates along the dotted perimeter. Allow 0.75pt
  // displacement, while separately checking the amount of painted outline.
  const nearby = (data: Uint8Array, i: number) => {
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++)
      if (isBlue(data, i + (dy * raster.width + dx) * 4)) return true;
    return false;
  };
  for (let i = 0; i < raster.data.length; i += 4) {
    const actual = raster.data[i]! < 100 && raster.data[i + 1]! < 100 && raster.data[i + 2]! > 200;
    const expected = oracle.data[i]! < 100 && oracle.data[i + 1]! < 100 && oracle.data[i + 2]! > 200;
    if (actual) blue++;
    if (expected) expectedBlue++;
    if (actual && !nearby(oracle.data, i) || expected && !nearby(raster.data, i)) difference++;
  }
  assert.ok(blue > 2000, `painted outline pixels: ${blue}`);
  assert.ok(Math.abs(blue - expectedBlue) < expectedBlue * 0.05, `painted pixels: ${blue} versus ${expectedBlue}`);
  assert.ok(difference < expectedBlue * 0.01, `outline differs at ${difference} of ${expectedBlue} pixels`);
  assert.deepEqual(line.dashArray ?? [], dash);
});

function deck(definition = 'draw:style="rect" draw:dots1="1" draw:dots1-length="8pt" draw:distance="4pt"', automatic = false) {
  const dash = `<draw:stroke-dash draw:name="Named" ${definition}/>`;
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles>${automatic ? '' : dash}<style:default-style style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="dash" draw:stroke-dash="Named" svg:stroke-width="2pt" svg:stroke-color="#0000ff"/></style:default-style><style:style style:name="Parent" style:family="graphic"><style:graphic-properties svg:stroke-opacity="50%"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles>${automatic ? dash : ''}<style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"/>${[["Hidden", "none"], ["Solid", "solid"]].map(([name, stroke]) => `<style:style style:name="${name}" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties draw:stroke="${stroke}" svg:stroke-opacity="100%"/></style:style>`).join('')}<style:style style:name="Fill" style:family="graphic"><style:graphic-properties draw:stroke="none" draw:fill="solid" draw:fill-color="#ff0000"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${["Child", "Hidden", "Solid", "Child"].map((name, index) => `<draw:ellipse draw:style-name="${name}" svg:x="40pt" svg:y="${40 + index * 40}pt" svg:width="160pt" svg:height="20pt"/>`).join('')}<draw:rect draw:style-name="Fill" svg:x="40pt" svg:y="200pt" svg:width="160pt" svg:height="20pt"/></draw:page></office:presentation></office:body></office:document-content>`)
  });
}
for (const automatic of [false, true]) it(`inherits named dashes and restores opacity, no-stroke, solid and fill state (automatic=${automatic})`, async () => {
  const pdf = await convert(deck(undefined, automatic)), page = pdf.getPage(0);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  for (const y of [50, 170]) {
    assert.deepEqual(sample(raster, 199, y - 2), [128, 128, 255]);
    assert.deepEqual(sample(raster, 120, y), [255, 255, 255]);
    assert.deepEqual(sample(raster, 38, y), [255, 255, 255]);
    assert.deepEqual(sample(raster, 202, y), [255, 255, 255]);
  }
  assert.deepEqual(sample(raster, 199, 90), [255, 255, 255]);
  assert.deepEqual(sample(raster, 199, 130), [0, 0, 255]);
  assert.deepEqual(sample(raster, 50, 210), [255, 0, 0]);
  const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.deepEqual(strokes.map(path => path.dashArray ?? []), [[8, 4], [], [8, 4]]);
});

for (const [definition, expected] of [
  ['draw:dots1="2" draw:dots1-length="100%" draw:dots2="1" draw:dots2-length="400%" draw:distance="200%"', [2.0125984251968503, 4.025196850393701, 2.0125984251968503, 4.025196850393701, 8.050393700787401, 4.025196850393701]],
  ['draw:dots1="1" draw:distance="4pt"', [2, 4]]
] as const) it(`resolves dot counts and stroke-relative lengths: ${definition}`, async () => {
  const pdf = await convert(deck(definition));
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().paths[0]!.dashArray, expected);
});

for (const mode of ["cancel", "budget", "count"] as const) it(`keeps dashed output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const input = deck(mode === "count" ? 'draw:dots1="1000000000" draw:dots1-length="8pt" draw:distance="4pt"' : undefined);
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    let diagnostic = "";
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    if (mode === "count") {
      assert.notEqual((await conversion).exitCode, 0);
      assert.ok(diagnostic.includes("ODF stroke dash"), diagnostic);
    } else await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
