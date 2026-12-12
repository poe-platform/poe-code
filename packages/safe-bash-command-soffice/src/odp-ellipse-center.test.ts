import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odp-ellipse-center/${name}`, import.meta.url)));
async function convert(input: Uint8Array, invalid = false) {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odp", input);
    if (invalid) await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    if (!invalid) assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    if (invalid) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(diagnostic.includes("Invalid"), diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      return undefined;
    }
    assert.equal(result.exitCode, 0, diagnostic);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
for (const name of ["xywh", "radii", "r-single", "circle"]) it(`retains recorded ${name} geometry and paint`, async () => {
  const pdf = (await convert(fixture(`${name}.odp`)))!;
  const reference = PdfDocument.load(fixture(`${name}-wasm.pdf`));
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), reference.extractPages().map(page => [page.width, page.height]));
  const actual = pdf.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  const expected = reference.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.ok(actual, "shape is visible");
  assert.deepEqual(actual.fillColor, reference.getPage(0).evaluateDisplayList().paths.find(path => path.fillColor?.r === 1 && path.fillColor.g === 0)?.fillColor);
  assert.deepEqual(actual.strokeColor, expected.strokeColor);
  assert.ok(Math.abs(actual.strokeWidth! - expected.strokeWidth!) < 0.03);
  // Cubic endpoints include all four extrema, independent of curve start/order.
  const bounds = (path: typeof actual) => {
    const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "cubic");
    return [Math.min(...points.map(p => p.x)), Math.min(...points.map(p => p.y)), Math.max(...points.map(p => p.x)), Math.max(...points.map(p => p.y))];
  };
  bounds(actual).forEach((value, i) => assert.ok(Math.abs(value - bounds(expected)[i]!) < 0.04, `${bounds(actual)} != ${bounds(expected)}`));
});
function deck(geometry: string, element = "ellipse", fill = "solid") {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style"><office:automatic-styles><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="${fill}" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:${element} draw:style-name="G" ${geometry}/></draw:page></office:presentation></office:body></office:document-content>`)});
}
for (const center of ["", 'svg:cx="0pt" svg:cy="0pt"', 'svg:cx="120pt" svg:cy="80pt"'])
for (const single of [false, true]) it(`normalizes ${single ? "single" : "unequal"} radii with center ${center || "default"}`, async () => {
  const x = center.includes("120") ? 120 : 0, y = center.includes("80") ? 80 : 0;
  const radii = single ? 'svg:r="30pt"' : 'svg:rx="30pt" svg:ry="15pt"', ry = single ? 30 : 15;
  const actual = (await convert(deck(`${center} ${radii}`)))!;
  const expected = (await convert(deck(`svg:x="${x - 30}pt" svg:y="${y - ry}pt" svg:width="60pt" svg:height="${2 * ry}pt"`)))!;
  assert.deepEqual(actual.getPage(0).evaluateDisplayList().paths, expected.getPage(0).evaluateDisplayList().paths);
});
for (const geometry of ['svg:r="-1pt"', 'svg:rx="20pt" svg:ry="-1pt"', 'svg:rx="bad" svg:ry="1pt"', 'svg:width="-1pt" svg:height="2pt"'])
it(`rejects invalid dimensions atomically: ${geometry}`, async () => { await convert(deck(geometry), true); });

for (const fill of ["solid", "none"])
for (const [cx, cy, radius] of [[144, 108, 36], [240, 180, 18]] as const)
it(`retains ${fill} circle at ${cx},${cy} with radius ${radius}`, async () => {
  const actual = (await convert(deck(`svg:cx="${cx}pt" svg:cy="${cy}pt" svg:r="${radius}pt"`, "circle", fill)))!;
  const expected = (await convert(deck(`svg:x="${cx - radius}pt" svg:y="${cy - radius}pt" svg:width="${2 * radius}pt" svg:height="${2 * radius}pt"`, "ellipse", fill)))!;
  const paths = actual.getPage(0).evaluateDisplayList().paths;
  assert.ok(paths.some(path => path.strokeColor), "circle outline is visible");
  assert.deepEqual(paths, expected.getPage(0).evaluateDisplayList().paths);
  assert.deepEqual(actual.extractPages().map(page => [page.width, page.height]), expected.extractPages().map(page => [page.width, page.height]));
});
