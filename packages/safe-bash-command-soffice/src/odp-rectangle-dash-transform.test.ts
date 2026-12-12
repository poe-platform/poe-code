import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odp-rectangle-dash-transform/wasm-paths.json" with {type: "json"};

async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = route === "file" ? await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odp"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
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

function checkPaint(pdf: PdfDocument, points: {x: number; y: number}[]) {
  const page = pdf.getPage(0), path = page.evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(path.strokeWidth, 2);
  assert.deepEqual(path.dashArray, [8, 4]);
  const actual = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
  assert.equal(actual.length, points.length - 1);
  for (const [index, point] of actual.entries()) {
    assert.ok(Math.abs(point.x - points[index]!.x) < 0.06 && Math.abs(point.y - points[index]!.y) < 0.06,
      `vertex ${index}: ${JSON.stringify(point)} != ${JSON.stringify(points[index])}`);
  }
  const raster = decodePngImage(page.renderToPng({scale: 4}));
  const height = pdf.extractPages()[0]!.height;
  let distance = 0;
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1]!, to = points[index]!;
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    for (let along = 2; along < length - 2; along++) {
      const phase = (distance + along) % 12;
      // Stay clear of raster antialiasing and the oracle's 1/100 mm rounding.
      if (phase < 1 || Math.abs(phase - 8) < 1 || phase > 11) continue;
      const x = from.x + (to.x - from.x) * along / length;
      const y = height - from.y - (to.y - from.y) * along / length;
      const color = sample(raster, x * 4, y * 4);
      // The marker overlaps one edge: grayscale text in gaps is not blue paint.
      assert.equal(color[2]! - color[0]! > 128, phase < 8,
        `paint on edge ${index} at contour distance ${distance + along}`);
    }
    distance += length;
  }
}

// Recorded actual LibreOffice WASM 24.8.8.0.0, converter 2.7.2.
for (const route of ["command", "file"] as const)
for (const [name, segments] of Object.entries(recorded))
it(`preserves recorded rectangle dash traversal for ${name} (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-rectangle-dash-transform/${name}.odp`, import.meta.url))), route);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  checkPaint(pdf, segments.flatMap(segment => "x" in segment ? [{x: segment.x!, y: segment.y!}] : []));
});

for (const [name, transform, points] of [
  ["double reflection", "scale(-1 -1) translate(400pt 300pt)", [[328, 312], [400, 312], [400, 240], [256, 240], [256, 312], [328, 312]]],
  ["rotation and reflection", `scale(-1 1) rotate(${Math.PI / 2}) translate(200pt 100pt)`, [[272, 368], [272, 296], [200, 296], [200, 440], [272, 440], [272, 368]]],
  ["matrix reflection", "matrix(-1 0 0 1 400pt 144pt)", [[328, 324], [256, 324], [256, 396], [400, 396], [400, 324], [328, 324]]]
] as const) it(`keeps dash paint continuous through ${name}`, async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:style="style" xmlns:svg="svg"><office:automatic-styles><draw:stroke-dash draw:name="D" draw:dots1="1" draw:dots1-length="8pt" draw:distance="4pt"/><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="dash" draw:stroke-dash="D" svg:stroke-width="2pt" svg:stroke-color="#0000ff"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:rect draw:style-name="G" svg:width="144pt" svg:height="72pt" draw:transform="${transform}"/></draw:page></office:presentation></office:body></office:document-content>`)});
  const pdf = await convert(input);
  const height = pdf.extractPages()[0]!.height;
  checkPaint(pdf, points.map(([x, y]) => ({x, y: y + height - 540})));
});
