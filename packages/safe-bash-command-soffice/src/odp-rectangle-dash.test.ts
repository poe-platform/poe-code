import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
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
// Recorded LibreOffice WASM 24.8.8.0.0 controls. Its hundredth-mm rounding
// gives [7.99357, 3.99678] and [2.01256, 3.99678]; authored points are exact here.
for (const route of ["command", "file"] as const)
for (const [name, dash, bluePixels] of [["solid", [], 13804], ["dash", [8, 4], 9108], ["dot", [2, 4], 4256], ["inherited", [8, 4], 9108]] as const)
it(`paints the recorded ODP ${name} rectangle (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-rectangle-dash/${name}.odp`, import.meta.url))), route);
  const page = pdf.getPage(0), paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  assert.equal(paths.length, 1);
  const rectangle = paths[0]!;
  assert.deepEqual(rectangle.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(rectangle.strokeWidth, 2);
  assert.deepEqual(rectangle.dashArray ?? [], dash);
  assert.deepEqual(rectangle.segments, dash.length ? [
    {kind: "move", x: 144, y: 396}, {kind: "line", x: 72, y: 396},
    {kind: "line", x: 72, y: 468}, {kind: "line", x: 216, y: 468},
    {kind: "line", x: 216, y: 396}, {kind: "close"}
  ] : [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
  const raster = decodePngImage(page.renderToPng({scale: 4}));
  for (let distance = 1; distance < 142; distance += 3) {
    const painted = !dash.length || distance % (dash[0]! + dash[1]!) < dash[0]!;
    for (const [x, y] of [[72 + distance, 72], [216 - distance, 144], ...(distance < 70 ? [[216, 72 + distance], [72, 144 - distance]] : [])])
      assert.deepEqual(sample(raster, x! * 4, y! * 4), painted ? [0, 0, 255] : [255, 255, 255], `paint at (${x}, ${y})`);
  }
  let blue = 0;
  for (let offset = 0; offset < raster.data.length; offset += 4)
    if (raster.data[offset] === 0 && raster.data[offset + 1] === 0 && raster.data[offset + 2] === 255) blue++;
  // Unit rounding moves dot edges off the pixel grid, reducing fully blue pixels
  // in the recorded raster; exact painted/gap samples above remain mandatory.
  assert.ok(Math.abs(blue - bluePixels) < bluePixels * 0.1, `${blue} blue pixels versus recorded ${bluePixels}`);
});

function deck(definition = 'draw:style="rect" draw:dots1="1" draw:dots1-length="8pt" draw:distance="4pt"', automatic = false) {
  const dash = `<draw:stroke-dash draw:name="Named" ${definition}/>`;
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles>${automatic ? '' : dash}<style:default-style style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="dash" draw:stroke-dash="Named" svg:stroke-width="2pt" svg:stroke-color="#0000ff"/></style:default-style><style:style style:name="Parent" style:family="graphic"><style:graphic-properties svg:stroke-opacity="50%"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles>${automatic ? dash : ''}<style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"/>${[["Hidden", "none"], ["Solid", "solid"]].map(([name, stroke]) => `<style:style style:name="${name}" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties draw:stroke="${stroke}" svg:stroke-opacity="100%"/></style:style>`).join('')}<style:style style:name="Fill" style:family="graphic"><style:graphic-properties draw:stroke="none" draw:fill="solid" draw:fill-color="#ff0000"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${["Child", "Hidden", "Solid", "Child"].map((name, index) => `<draw:rect draw:style-name="${name}" svg:x="40pt" svg:y="${40 + index * 100}pt" svg:width="144pt" svg:height="72pt"/>`).join('')}<draw:rect draw:style-name="Fill" svg:x="40pt" svg:y="440pt" svg:width="160pt" svg:height="20pt"/><draw:line draw:style-name="Solid" svg:x1="40pt" svg:y1="500pt" svg:x2="184pt" svg:y2="500pt"/><draw:ellipse draw:style-name="Solid" svg:x="40pt" svg:y="540pt" svg:width="144pt" svg:height="40pt"/></draw:page></office:presentation></office:body></office:document-content>`)
  });
}
for (const automatic of [false, true]) it(`inherits named dashes and restores opacity, no-stroke, solid and fill state (automatic=${automatic})`, async () => {
  const pdf = await convert(deck(undefined, automatic)), page = pdf.getPage(0);
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  for (const y of [40, 340]) {
    assert.deepEqual(sample(raster, 42, y), [128, 128, 255]);
    assert.deepEqual(sample(raster, 50, y), [255, 255, 255]);
    assert.deepEqual(sample(raster, 38, y), [255, 255, 255]);
    assert.deepEqual(sample(raster, 186, y), [255, 255, 255]);
  }
  for (const x of [42, 50]) {
    assert.deepEqual(sample(raster, x, 140), [255, 255, 255]);
    assert.deepEqual(sample(raster, x, 240), [0, 0, 255]);
  }
  assert.deepEqual(sample(raster, 50, 450), [255, 0, 0]);
  const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.deepEqual(strokes.map(path => path.dashArray ?? []), [[8, 4], [], [8, 4], [], []]);
  assert.deepEqual(sample(raster, 50, 500), [0, 0, 255]);
  assert.deepEqual(sample(raster, 184, 560), [0, 0, 255]);
});

it("composites translucent dashed outlines over their independent fill", async () => {
  const entries = readZipArchiveEntries(deck());
  entries.set("styles.xml", encode(new TextDecoder().decode(entries.get("styles.xml"))
    .replace('svg:stroke-opacity="50%"', 'svg:stroke-opacity="50%" draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="25%"')));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 4}));
  for (const [x, y, color] of [[42, 39.5, [128, 128, 255]], [50, 39.5, [255, 255, 255]],
    [42, 40.5, [128, 96, 223]], [50, 40.5, [255, 191, 191]], [80, 60, [255, 191, 191]]] as const)
    sample(raster, x * 4, y * 4).forEach((value, channel) => assert.ok(Math.abs(value - color[channel]!) <= 1, `paint at (${x}, ${y}): ${value} != ${color[channel]}`));
});

it("aligns relative dashes around the entire rectangle and retains opacity and solid strokes", async () => {
  const relative = await convert(deck('draw:dots1="2" draw:dots1-length="100%" draw:dots2="1" draw:dots2-length="400%" draw:distance="200%"'));
  // 2pt imports as 71 hundredths of a millimetre. An absolute pattern
  // with that metric provides an independent full-perimeter paint control.
  const unit = 71 * 72 / 2540;
  const absolute = await convert(deck(`draw:dots1="2" draw:dots1-length="${unit}pt" draw:dots2="1" draw:dots2-length="${unit * 4}pt" draw:distance="${unit * 2}pt"`));
  assert.deepEqual(relative.getPage(0).renderToPng({scale: 4}), absolute.getPage(0).renderToPng({scale: 4}));
});

for (const mode of ["cancel", "budget", "count"] as const) it(`keeps dashed rectangle output atomic on ${mode}`, async () => {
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
