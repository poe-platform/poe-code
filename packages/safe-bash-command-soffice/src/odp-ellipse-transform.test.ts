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

function endpoints(pdf: PdfDocument) {
  const height = pdf.extractPages()[0]!.height;
  return pdf.getPage(0).evaluateDisplayList().paths[0]!.segments.flatMap(segment =>
    segment.kind === "move" || segment.kind === "cubic" ? [[segment.x, height - segment.y]] : []);
}

function checkEndpoints(pdf: PdfDocument, expected: readonly (readonly number[])[], tolerance = 0.04) {
  const actual = endpoints(pdf);
  assert.equal(actual.length, expected.length);
  actual.forEach((point, index) => point.forEach((value, axis) =>
    assert.ok(Math.abs(value - expected[index]![axis]!) < tolerance, `${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)));
}

// Actual recorded LibreOffice WASM 24.8.8.0.0 PDFs from converter 2.7.2.
// Source coordinates and outline widths are rounded to 1/100 mm.
for (const name of ["control", "translate", "rotate0", "rotate30", "rotate90", "scale"])
for (const route of name === "scale" ? ["command", "file"] as const : ["command"] as const)
it(`matches recorded ellipse ${name} curves, orientation and uniform outline (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-transform/${name}.odp`, import.meta.url))), route);
  const reference = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-transform/${name}-wasm.pdf`, import.meta.url))));
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  const page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  const expected = reference.getPage(0).evaluateDisplayList().paths.find(path => path.strokeColor)!;
  const curves = expected.segments.filter(segment => segment.kind === "cubic");
  assert.equal(curves.length, 12);
  const start = expected.segments[0]!;
  assert.equal(start.kind, "move");
  if (start.kind !== "move") return;
  const height = reference.extractPages()[0]!.height;
  checkEndpoints(pdf, [start, ...curves.filter((_, i) => i % 3 === 2)].map(point => [point.x, height - point.y]));
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(paths[0]!.strokeColor, expected.strokeColor);
  assert.ok(Math.abs(paths[0]!.strokeWidth! - expected.strokeWidth!) < 0.02);
  const raster = decodePngImage(page.renderToPng({scale: 2}));
  const oracle = decodePngImage(reference.getPage(0).renderToPng({scale: 2}));
  assert.equal(raster.width, oracle.width);
  assert.equal(raster.height, oracle.height);
  let colored = 0, difference = 0;
  // Compare the whole colored contour, including the rotated curves, ignoring text.
  for (let i = 0; i < raster.data.length; i += 4) {
    const actualBlue = raster.data[i]! < 100 && raster.data[i + 1]! < 100 && raster.data[i + 2]! > 200;
    const expectedBlue = oracle.data[i]! < 100 && oracle.data[i + 1]! < 100 && oracle.data[i + 2]! > 200;
    const actualRed = raster.data[i]! > 200 && raster.data[i + 1]! < 100 && raster.data[i + 2]! < 100;
    const expectedRed = oracle.data[i]! > 200 && oracle.data[i + 1]! < 100 && oracle.data[i + 2]! < 100;
    if (actualBlue || actualRed) colored++;
    if (actualBlue !== expectedBlue || actualRed !== expectedRed) difference++;
  }
  assert.ok(colored > 24000, `colored pixels: ${colored}`);
  assert.ok(difference < 240, `contour/outline differs at ${difference} pixels`);
  if (name === "scale") {
    const blue = (x: number, y: number) => {
      const at = (y * raster.width + x) * 4;
      return raster.data[at] === 0 && raster.data[at + 1] === 0 && raster.data[at + 2] === 255;
    };
    assert.equal(Array.from({length: 16}, (_, i) => blue(280 + i, 324)).filter(Boolean).length, 4);
    assert.equal(Array.from({length: 16}, (_, i) => blue(504, 280 + i)).filter(Boolean).length, 4);
  }
});

function deck(transform: string, opacity = 100) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="${opacity}%" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt" svg:stroke-opacity="${opacity}%"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:ellipse draw:style-name="G" svg:x="12pt" svg:y="24pt" svg:width="40pt" svg:height="20pt" draw:transform="${transform}"/><draw:frame svg:x="40pt" svg:y="300pt" svg:width="200pt" svg:height="50pt"><draw:text-box><text:p>Following marker</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
}

for (const [transform, expected] of [
  ["scale(2 0.5) translate(100pt 100pt)", [[164, 122], [124, 117], [164, 112], [204, 117], [164, 122]]],
  ["translate(100pt 100pt) scale(2 0.5)", [[264, 72], [224, 67], [264, 62], [304, 67], [264, 72]]],
  [`rotate(${Math.atan(0.75)}) scale(2 0.5) translate(100pt 100pt)`, [[204, 108], [160, 110], [180, 100], [224, 98], [204, 108]]],
  [`translate(100pt 100pt) rotate(${Math.PI / 2}) translate(0pt 400pt)`, [[144, 268], [134, 288], [124, 268], [134, 248], [144, 268]]]
] as const) it(`applies nonzero SVG origin before authored ${transform}`, async () => {
  const pdf = await convert(deck(transform, 50), "command"), control = await convert(deck(""), "command");
  checkEndpoints(pdf, expected);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  assert.equal(pdf.extractText().trim(), "Following marker");
  assert.equal(display.paths[0]!.fillAlpha, 0.5);
  assert.equal(display.paths[1]!.strokeAlpha, 0.5);
  assert.equal(display.paths[1]!.strokeWidth, 2);
});

for (const mode of ["cancel", "budget", "invalid", "oversized", "overflow"] as const)
it(`preserves source and existing output on transformed ellipse ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const input = deck(mode === "invalid" ? "scale(nope)" : mode === "oversized" ? "translate(1pt) ".repeat(400) : mode === "overflow" ? "scale(1e308) scale(1e308)" : "scale(2 0.5) translate(100pt 100pt)");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(failure); return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (mode === "cancel" || mode === "budget") await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
    else assert.notEqual((await conversion).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
