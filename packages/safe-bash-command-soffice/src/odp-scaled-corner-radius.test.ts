import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odp-scaled-corner-radius/wasm-curves.json" with {type: "json"};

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

function curves(pdf: PdfDocument) {
  const height = pdf.extractPages()[0]!.height, result: number[][][] = [];
  let previous = [0, 0];
  for (const segment of pdf.getPage(0).evaluateDisplayList().paths[0]!.segments) {
    if (segment.kind === "cubic") result.push([previous, [segment.x1, height - segment.y1], [segment.x2, height - segment.y2], [segment.x, height - segment.y]]);
    if (segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic") previous = [segment.x, height - segment.y];
  }
  return result;
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2.
// Its source length rounding to 1/100 mm accounts for the small tolerance.
for (const route of ["command", "file"] as const)
for (const [name, expected] of Object.entries(recorded))
it(`preserves absolute rounded radii through ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-scaled-corner-radius/${name}.odp`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0);
  assert.deepEqual(pdf.extractPages().map(p => [p.width, p.height]), [[720, 540]]);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  const paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(paths[0]!.strokeWidth, 2);
  const actual = curves(pdf);
  assert.equal(actual.length, 4);
  actual.forEach((curve, i) => curve.flat().forEach((value, j) => assert.ok(Math.abs(value - expected[i]!.flat()[j]!) < 0.06,
    `curve ${i} coordinate ${j}: ${value} != ${expected[i]!.flat()[j]}`)));
  const raster = decodePngImage(page.renderToPng({scale: 2}));
  // Check the painted outline and both sides of every recorded corner contour.
  for (const curve of expected) for (const t of [0.2, 0.5, 0.8]) {
    const u = 1 - t;
    const point = [0, 1].map(axis => u ** 3 * curve[0]![axis]! + 3 * u ** 2 * t * curve[1]![axis]! + 3 * u * t ** 2 * curve[2]![axis]! + t ** 3 * curve[3]![axis]!);
    const tangent = [0, 1].map(axis => 3 * u ** 2 * (curve[1]![axis]! - curve[0]![axis]!) + 6 * u * t * (curve[2]![axis]! - curve[1]![axis]!) + 3 * t ** 2 * (curve[3]![axis]! - curve[2]![axis]!));
    const length = Math.hypot(...tangent);
    for (const [offset, color] of [[0, [0, 0, 255]], [3, [255, 0, 0]], [-3, [255, 255, 255]]] as const) {
      const x = Math.floor((point[0]! + offset * tangent[1]! / length) * 2);
      const y = Math.floor((point[1]! - offset * tangent[0]! / length) * 2);
      const at = (y * raster.width + x) * 4;
      assert.deepEqual([...raster.data.subarray(at, at + 3)], color, `corner paint at ${point}, offset ${offset}`);
    }
  }
});

function deck(width: number, height: number, transform: string) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:style="style" xmlns:svg="svg"><office:automatic-styles><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-width="2pt" svg:stroke-color="#0000ff"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:rect draw:style-name="G" svg:width="${width}pt" svg:height="${height}pt" draw:corner-radius="18pt" draw:transform="${transform}"/></draw:page></office:presentation></office:body></office:document-content>`)});
}

for (const [name, width, height, sx, sy, rotation] of [
  ["clamp both final axes", 144, 72, 0.1, 0.25, 0],
  ["clamp final width", 144, 72, 0.1, 2, 0],
  ["clamp final height", 144, 72, 2, 0.25, 0],
  ["grow beyond original clamp", 20, 10, 3, 4, 0],
  ["rotation with scale", 144, 72, 2, 0.5, Math.PI / 6],
  ["rotation only", 144, 72, 1, 1, Math.PI / 6]
] as const) it(`matches an authored final-size rounded rectangle: ${name}`, async () => {
  const transform = `rotate(${rotation}) translate(100pt 200pt)`;
  const actual = await convert(deck(width, height, `scale(${sx} ${sy}) ${transform}`), "command");
  const expected = await convert(deck(width * sx, height * sy, transform), "file");
  assert.deepEqual(curves(actual), curves(expected));
  assert.deepEqual(actual.getPage(0).renderToPng({scale: 2}), expected.getPage(0).renderToPng({scale: 2}));
});
