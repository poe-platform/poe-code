import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function sample(raster: ReturnType<typeof decodePngImage>, x: number, y: number) {
  const offset = (Math.floor(y * 4) * raster.width + Math.floor(x * 4)) * 4;
  return [...raster.data.subarray(offset, offset + 3)];
}

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: butt=0, round=1, square=2.
// Each fixture retains a 2pt blue stroke and absolute [8pt, 4pt] dashes.
for (const route of ["command", "file"] as const)
for (const shape of ["rectangle", "rounded"] as const)
it(`retains recorded ${shape} caps and painted dash ends (${route})`, async () => {
  let geometry: unknown;
  const rasters: ReturnType<typeof decodePngImage>[] = [];
  for (const [cap, name] of ["butt", "round", "square"].entries()) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-rectangle-cap/odp-cap-curves-${shape}-${name}.odp`, import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0);
    const paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
    assert.equal(paths.length, 1);
    const path = paths[0]!;
    assert.equal(path.lineCap ?? 0, cap);
    assert.equal(path.lineJoin, 1);
    assert.equal(path.strokeWidth, 2);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    assert.deepEqual(path.dashArray, [8, 4]);
    assert.equal(path.dashPhase ?? 0, 0);
    geometry ??= path.segments;
    assert.deepEqual(path.segments, geometry);
    assert.equal(path.segments.filter(segment => segment.kind === "cubic").length, shape === "rounded" ? 4 : 0);
    const raster = decodePngImage(page.renderToPng({scale: 4}));
    rasters.push(raster);
    // The ordinary contour goes left from (144,144), the translated rounded
    // contour goes right from (264,264). Check both ends of successive dashes.
    const x = shape === "rounded" ? 264 : 144, y = shape === "rounded" ? 264 : 144;
    const direction = shape === "rounded" ? 1 : -1;
    for (const start of [12, 24, 36]) {
      for (const [along, normal, painted] of [
        [start - 0.5, 0, cap !== 0], [start + 8.5, 0, cap !== 0],
        [start + 4, 0, true], [start + 10, 0, false]
      ] as const) {
        assert.deepEqual(sample(raster, x + direction * along, y + normal), painted ? [0, 0, 255] : [255, 255, 255], `${name} dash at ${along},${normal}`);
      }
      // Allow antialiasing at the circular edge; square corners remain fully blue.
      const corner = sample(raster, x + direction * (start + 8.75), y + 0.75);
      assert.ok(cap === 2 ? corner[0] === 0 : corner[0]! > 200);
    }
  }
  // Full contours must also gain cap paint on the other edges and curved corners.
  const additions = rasters.slice(1).map(raster => {
    let count = 0;
    for (let at = 0; at < raster.data.length; at += 4)
      if (raster.data[at]! < rasters[0]!.data[at]!) count++;
    return count;
  });
  assert.ok(additions[0]! > 1000);
  assert.ok(additions[1]! > additions[0]!);
});

function deck(radius: number, transform: string, stroke = "dash", cap = "round") {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><draw:stroke-dash draw:name="D" draw:dots1="1" draw:dots1-length="8pt" draw:distance="4pt"/><style:default-style style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="25%" draw:stroke="${stroke}" draw:stroke-dash="D" svg:stroke-width="2pt" svg:stroke-color="#0000ff" svg:stroke-opacity="50%" svg:stroke-linecap="${cap}" draw:stroke-linejoin="bevel"/></style:default-style><style:style style:name="Parent" style:family="graphic"/></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles><style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"/><style:style style:name="Butt" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties svg:stroke-linecap="butt"/></style:style><style:style style:name="Square" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties svg:stroke-linecap="square"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${["Child", "Butt", "Square", "Child"].map((name, i) => `<draw:rect draw:style-name="${name}" svg:x="40pt" svg:y="${40 + i * 100}pt" svg:width="144pt" svg:height="72pt" draw:corner-radius="${radius}pt" draw:transform="${transform}"/>`).join("")}<draw:line draw:style-name="Butt" svg:x1="40pt" svg:y1="460pt" svg:x2="184pt" svg:y2="460pt"/><draw:rect draw:style-name="Butt" svg:x="40pt" svg:y="480pt" svg:width="144pt" svg:height="32pt"/></draw:page></office:presentation></office:body></office:document-content>`)
  });
}

for (const radius of [0, 18])
for (const transform of ["", "scale(-1 1) translate(400pt 0pt)", "scale(1.5 0.75)", "rotate(0.2) translate(80pt 80pt)"])
it(`keeps inherited, reset and direct rectangle caps with radius ${radius}, transform '${transform}'`, async () => {
  const page = (await convert(deck(radius, transform))).getPage(0);
  const paths = page.evaluateDisplayList().paths;
  const strokes = paths.filter(path => path.strokeColor);
  assert.deepEqual(strokes.map(path => path.lineCap ?? 0), [1, 0, 2, 1, 0, 0]);
  for (const path of strokes) {
    assert.equal(path.strokeWidth, 2);
    assert.equal(path.strokeAlpha, 0.5);
    assert.deepEqual(path.dashArray, [8, 4]);
    assert.equal(path.dashPhase ?? 0, 0);
  }
  for (const path of strokes.filter((_, i) => i !== 4)) assert.equal(path.lineJoin, 2);
  const fills = paths.filter(path => path.fillColor);
  assert.equal(fills.length, 5);
  for (const path of fills) {
    assert.deepEqual(path.fillColor, {r: 1, g: 0, b: 0});
    assert.equal(path.fillAlpha, 0.25);
  }
  const control = (await convert(deck(radius, transform, "dash", "butt"))).getPage(0);
  assert.deepEqual(paths.map(path => path.segments), control.evaluateDisplayList().paths.map(path => path.segments));
  const raster = decodePngImage(page.renderToPng({scale: 4}));
  const controlRaster = decodePngImage(control.renderToPng({scale: 4}));
  let added = 0;
  for (let at = 0; at < raster.data.length; at += 4)
    if (raster.data[at]! < controlRaster.data[at]!) added++;
  assert.ok(added > 1000, `transformed round dash caps added ${added} painted pixels`);
  if (!transform) {
    const direction = radius ? 1 : -1;
    for (let i = 0; i < 4; i++) {
      const x = 112 + direction * 8.5, y = 112 + i * 100;
      assert.deepEqual(sample(raster, x, y + 0.25), i === 1 ? [255, 255, 255] : [128, 128, 255]);
      const inside = sample(raster, x, y - 0.5);
      const expected = i === 1 ? [255, 191, 191] : [128, 96, 223];
      inside.forEach((value, channel) => assert.ok(Math.abs(value - expected[channel]!) <= 1));
    }
  }
});

for (const radius of [0, 18]) it(`leaves closed solid rectangle paint unchanged (radius=${radius})`, async () => {
  const rasters = [];
  for (const cap of ["butt", "round", "square"]) {
    const page = (await convert(deck(radius, "", "solid", cap))).getPage(0);
    rasters.push(decodePngImage(page.renderToPng({scale: 1})).data);
  }
  assert.deepEqual(rasters[1], rasters[0]);
  assert.deepEqual(rasters[2], rasters[0]);
});
