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

// Actual LibreOffice WASM 24.8.8.0.0 PDFs, converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No reference runtime in tests.
for (const route of ["command", "file"] as const)
for (const name of ["default", "round", "bevel"])
it(`matches recorded ${name} chord joins, geometry and corner silhouette (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-chord-linejoin/${name}.odp`, import.meta.url))), route);
  const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/odp-chord-linejoin/${name}-wasm.pdf`, import.meta.url))));
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  const page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1);
  const path = paths[0]!, expected = reference.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.equal(path.lineJoin ?? 0, expected.lineJoin);
  assert.equal(path.lineJoin, name === "bevel" ? 2 : 1);
  assert.deepEqual(path.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(path.strokeWidth, 12);
  assert.equal(path.fillAlpha, 1);
  assert.equal(path.strokeAlpha, 1);
  assert.deepEqual(path.segments.map(segment => segment.kind), ["move", "cubic", "cubic", "close"]);
  const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "cubic");
  const oraclePoints = expected.segments.filter(segment => segment.kind === "move" || segment.kind === "cubic");
  assert.equal(points.length, oraclePoints.length);
  points.forEach((point, index) => {
    const oracle = oraclePoints[index]!;
    assert.ok(Math.abs(point.x - oracle.x) < 0.04);
    assert.ok(Math.abs((page.height - point.y) - (reference.getPage(0).height - oracle.y)) < 0.04);
  });
  if (route === "file") return;
  const actual = decodePngImage(page.renderToPng({scale: 4}));
  const oracle = decodePngImage(reference.getPage(0).renderToPng({scale: 4}));
  const blue = (raster: typeof actual, x: number, y: number) => {
    const at = (y * raster.width + x) * 4;
    return raster.data[at]! < 100 && raster.data[at + 1]! < 100 && raster.data[at + 2]! > 200;
  };
  let colored = 0, differences = 0;
  // Include the former protruding corners; tolerate 0.75pt of reference
  // coordinate quantization and raster antialiasing.
  for (let y = 40 * 4; y < 150 * 4; y++) for (let x = 140 * 4; x < 260 * 4; x++) {
    const a = blue(actual, x, y), b = blue(oracle, x, y);
    if (a) colored++;
    if (a === b) continue;
    const other = a ? oracle : actual;
    let nearby = false;
    for (let dy = -3; dy <= 3 && !nearby; dy++) for (let dx = -3; dx <= 3; dx++) {
      if (blue(other, x + dx, y + dy)) { nearby = true; break; }
    }
    if (!nearby) differences++;
  }
  assert.ok(colored > 10000);
  assert.equal(differences, 0, "chord silhouette differs beyond 0.75pt");
});

for (const route of ["command", "file"] as const)
it(`scopes inherited and overridden joins on consecutive transformed shapes (${route})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const styles = ["Inherited", "Round", "Miter", "Bevel", "Inherited"];
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><style:style style:name="Parent" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="12pt" draw:stroke-linejoin="bevel"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text"><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style>${["Inherited", "Round", "Miter", "Bevel"].map(name => `<style:style style:name="${name}" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties ${name === "Inherited" ? "" : `draw:stroke-linejoin="${name.toLowerCase()}"`}/></style:style>`).join("")}</office:automatic-styles><office:body><office:presentation><draw:page>${styles.map((name, index) => `<draw:ellipse draw:style-name="${name}" draw:kind="cut" draw:start-angle="0" draw:end-angle="60" svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="72pt" draw:transform="scale(1.5 0.5) translate(10pt ${20 + index * 60}pt)"/>`).join("")}<draw:ellipse draw:style-name="Round" draw:kind="arc" draw:start-angle="0" draw:end-angle="60" svg:x="72pt" svg:y="450pt" svg:width="144pt" svg:height="72pt"/><draw:rect draw:style-name="Miter" svg:x="300pt" svg:y="72pt" svg:width="40pt" svg:height="40pt"/><draw:frame draw:style-name="Neutral" svg:x="40pt" svg:y="600pt" svg:width="200pt" svg:height="50pt"><draw:text-box><text:p>Following marker</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)
  });
  const pdf = await convert(input, route), page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(pdf.extractText().trim(), "Following marker");
  assert.equal(paths.length, 7);
  assert.deepEqual(paths.map(path => path.lineJoin ?? 0), [2, 1, 0, 2, 2, 0, 0]);
  paths.slice(0, 5).forEach((path, index) => {
    assert.equal(path.strokeWidth, 12, "transform must not scale the outline");
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    assert.deepEqual(path.fillColor, {r: 1, g: 0, b: 0});
    assert.equal(path.segments.at(-1)!.kind, "close");
    const start = path.segments[0]!;
    assert.equal(start.kind, "move");
    if (start.kind === "move") {
      assert.equal(start.x, 280);
      assert.ok(Math.abs(page.height - start.y - (76.8230854637602 * 0.5 + 20 + index * 60)) < 0.0001);
    }
  });
  assert.equal(paths[5]!.segments.some(segment => segment.kind === "close"), false);
  assert.equal(paths[5]!.fillColor, undefined);
  assert.deepEqual(paths[6]!.segments, [{kind: "rect", x: 300, y: page.height - 112, width: 40, height: 40}]);
});
