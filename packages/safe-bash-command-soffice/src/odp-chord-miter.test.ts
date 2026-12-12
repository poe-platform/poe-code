import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: 0 j 3.8637033051 M.
// The drawing stroke's minimum miter angle is 15 degrees; no oracle runs here.
for (const kind of ["cut", "section"]) it(`matches the recorded miter contour for ${kind}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-chord-miter/${kind}.odp`, import.meta.url)));
  const pdf = await convert(input, "command");
  const reference = PdfDocument.load(await readFile(new URL(`./fixtures/odp-chord-miter/${kind}-wasm.pdf`, import.meta.url)));
  const page = pdf.getPage(0), oracle = reference.getPage(0);
  const actual = page.evaluateDisplayList().paths[0]!;
  const expected = oracle.evaluateDisplayList().paths.find(path => path.strokeColor?.b === 1)!;
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  assert.equal(actual.lineJoin ?? 0, 0);
  assert.ok(Math.abs((actual.miterLimit ?? 10) - expected.miterLimit!) < 1e-9, "Impress miter threshold");
  assert.deepEqual(actual.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(actual.strokeColor, expected.strokeColor);
  assert.ok(Math.abs(actual.strokeWidth! - expected.strokeWidth!) < 0.04);
  assert.equal(actual.segments.at(-1)!.kind, "close");
  const raster = decodePngImage(page.renderToPng({scale: 4}));
  const recorded = decodePngImage(oracle.renderToPng({scale: 4}));
  assert.equal(raster.width, recorded.width);
  assert.equal(raster.height, recorded.height);
  const blue = (data: Uint8Array, at: number) => data[at]! < 100 && data[at + 1]! < 100 && data[at + 2]! > 200;
  let colored = 0, distant = 0;
  for (let y = 40 * 4; y < 160 * 4; y++) for (let x = 100 * 4; x < 260 * 4; x++) {
    const at = (y * raster.width + x) * 4;
    const a = blue(raster.data, at), b = blue(recorded.data, at);
    if (a) colored++;
    if (a === b) continue;
    const other = a ? recorded.data : raster.data;
    let nearby = false;
    for (let dy = -3; dy <= 3 && !nearby; dy++) for (let dx = -3; dx <= 3; dx++) {
      if (blue(other, ((y + dy) * raster.width + x + dx) * 4)) { nearby = true; break; }
    }
    if (!nearby) distant++;
  }
  assert.ok(colored > 1000);
  assert.equal(distant, 0, "blue contour differs beyond 0.75pt");
});

for (const route of ["command", "file"] as const)
for (const sweep of [40, 80, 240])
it(`uses a geometric chord miter threshold at ${sweep} degrees (${route})`, async () => {
  let geometry: unknown;
  for (const width of [4, 12]) {
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Miter" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="${width}pt" draw:stroke-linejoin="miter"/></style:style><style:style style:name="Following" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#00ff00" draw:stroke="solid" svg:stroke-color="#000000" svg:stroke-width="2pt" draw:stroke-linejoin="round"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:ellipse draw:style-name="Miter" draw:kind="cut" draw:start-angle="0" draw:end-angle="${sweep}" svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="144pt"/><draw:rect draw:style-name="Following" svg:x="300pt" svg:y="72pt" svg:width="40pt" svg:height="40pt"/></draw:page></office:presentation></office:body></office:document-content>`)});
    const page = (await convert(input, route)).getPage(0);
    const paths = page.evaluateDisplayList().paths;
    assert.equal(paths.length, 2);
    const [chord, following] = paths;
    assert.equal(chord!.lineJoin ?? 0, 0);
    assert.ok(Math.abs((chord!.miterLimit ?? 10) - 3.8637033051) < 1e-9);
    assert.equal(chord!.strokeWidth, width);
    assert.deepEqual(chord!.strokeColor, {r: 0, g: 0, b: 1});
    assert.deepEqual(chord!.fillColor, {r: 1, g: 0, b: 0});
    if (geometry) assert.deepEqual(chord!.segments, geometry, "width must not change the path");
    geometry = chord!.segments;
    assert.equal(following!.miterLimit ?? 10, 10, "restore graphics state after the chord");
    assert.equal(following!.lineJoin, 1);
    assert.equal(following!.strokeWidth, 2);
    assert.deepEqual(following!.strokeColor, {r: 0, g: 0, b: 0});
    assert.deepEqual(following!.fillColor, {r: 0, g: 1, b: 0});
    const raster = decodePngImage(page.renderToPng({scale: 4}));
    // A circle's chord corner has interior angle sweep/2. Probe inside its
    // theoretical miter tip: only sweeps below 60 degrees must bevel it away.
    const x = Math.floor((216 + width / 2 * 0.75) * 4);
    const y = Math.floor((144 + width / 2 * 0.75 / Math.tan(sweep * Math.PI / 720)) * 4);
    const at = (y * raster.width + x) * 4;
    assert.deepEqual([...raster.data.subarray(at, at + 3)], sweep < 60 ? [255, 255, 255] : [0, 0, 255]);
  }
});
