import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odp-rectangle-transform/wasm-paths.json" with {type: "json"};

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

function corners(pdf: PdfDocument) {
  const page = pdf.getPage(0), height = pdf.extractPages()[0]!.height;
  return page.evaluateDisplayList().paths[0]!.segments.flatMap(segment => {
    if (segment.kind === "rect") return [[segment.x, height - segment.y], [segment.x, height - segment.y - segment.height],
      [segment.x + segment.width, height - segment.y - segment.height], [segment.x + segment.width, height - segment.y]];
    return segment.kind === "move" || segment.kind === "line" ? [[segment.x, height - segment.y]] : [];
  });
}

function checkCorners(pdf: PdfDocument, expected: number[][], tolerance = 0.04) {
  const actual = corners(pdf);
  assert.equal(actual.length, 4);
  const first = actual.findIndex(point => Math.abs(point[0]! - expected[0]![0]!) < tolerance && Math.abs(point[1]! - expected[0]![1]!) < tolerance);
  assert.ok(first >= 0, `missing first corner in ${JSON.stringify(actual)}`);
  for (const [index, point] of expected.entries()) {
    const next = actual[(first + index) % 4]!;
    assert.ok(Math.abs(next[0]! - point[0]!) < tolerance && Math.abs(next[1]! - point[1]!) < tolerance,
      `incorrect path orientation: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  }
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2.
// Its 1/100 mm source-unit rounding differs by at most 0.04 pt.
for (const [name, expected] of Object.entries(recorded))
for (const route of name === "scale" ? ["command", "file"] as const : ["command"] as const)
it(`matches the recorded rectangle ${name} geometry and uniform outline (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-rectangle-transform/${name}.odp`, import.meta.url))), route);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  checkCorners(pdf, expected.corners);
  const page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
  assert.ok(Math.abs(paths[0]!.strokeWidth! - expected.width) < 0.02);
  const raster = decodePngImage(page.renderToPng({scale: 2}));
  const center = expected.corners.reduce(([x, y], point) => [x! + point[0]! / 4, y! + point[1]! / 4], [0, 0]);
  const offset = (Math.floor(center[1]! * 2) * raster.width + Math.floor(center[0]! * 2)) * 4;
  assert.deepEqual([...raster.data.subarray(offset, offset + 3)], [255, 0, 0]);
  if (name === "scale" || name === "matrix-scale" || name === "matrix-plain-scale") {
    const blue = (x: number, y: number) => {
      const at = (y * raster.width + x) * 4;
      return raster.data[at] === 0 && raster.data[at + 1] === 0 && raster.data[at + 2] === 255;
    };
    // Both the horizontal and vertical outline remain 2 pt (4 pixels) wide.
    assert.equal(Array.from({length: 16}, (_, i) => blue(280 + i, 320)).filter(Boolean).length, 4);
    assert.equal(Array.from({length: 16}, (_, i) => blue(400, 280 + i)).filter(Boolean).length, 4);
  }
});

function deck(transform: string, opacity = 100) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="${opacity}%" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt" svg:stroke-opacity="${opacity}%"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:rect draw:style-name="G" svg:x="12pt" svg:y="24pt" svg:width="40pt" svg:height="20pt" draw:transform="${transform}"/><draw:frame svg:x="40pt" svg:y="300pt" svg:width="200pt" svg:height="50pt"><draw:text-box><text:p>Following marker</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
}

for (const [transform, expected] of [
  ["skewX(0) translate(100pt 100pt)", [[112, 124], [152, 124], [152, 144], [112, 144]]],
  ["skewX(0.7853981633974483) translate(100pt 100pt) scale(2 0.5)", [[176, 62], [256, 62], [216, 72], [136, 72]]],
  ["translate(100pt 100pt) scale(2 0.5) skewX(0.7853981633974483)", [[162, 62], [242, 62], [232, 72], [152, 72]]],
  ["matrix(1 0 0 1 0 0)", [[12, 24], [52, 24], [52, 44], [12, 44]]],
  ["matrix(2 0 0 0.5 0 0) translate(100pt 100pt)", [[124, 112], [204, 112], [204, 122], [124, 122]]],
  ["translate(100pt 100pt) matrix(2 0 0 0.5 0 0)", [[224, 62], [304, 62], [304, 72], [224, 72]]],
  ["matrix(1 0.25 0.5 1 72pt 1in)", [[96, 99], [136, 109], [146, 129], [106, 119]]],
  ["matrix(1, 0, 0, 1, 2540, 1270)", [[84, 60], [124, 60], [124, 80], [84, 80]]],
  ["matrix(1e0 0 0 1 +2.54cm -10mm)", [[84, -4.346456692913389], [124, -4.346456692913389], [124, 15.653543307086611], [84, 15.653543307086611]]],
  ["matrix(1 0.25 0.5 1 0 0) scale(2 0.5) translate(100pt 100pt)", [[148, 113.5], [228, 118.5], [248, 128.5], [168, 123.5]]],
  [`rotate(${Math.PI / 2}) matrix(1 0.25 0.5 1 100pt 100pt)`, [[118, 94], [98, 54], [118, 59], [138, 99]]],
  [`matrix(1 0.25 0.5 1 0 0) rotate(${Math.PI / 2}) translate(100pt 100pt)`, [[127, 76], [137, 36], [157, 26], [147, 66]]],
  ["matrix(1 0.25 0.5 1 0 0) matrix(2 0 0 0.5 100pt 100pt)", [[148, 113.5], [228, 118.5], [248, 128.5], [168, 123.5]]],
  ["scale(2 0.5) translate(100pt 100pt)", [[124, 112], [204, 112], [204, 122], [124, 122]]],
  ["translate(100pt 100pt) scale(2 0.5)", [[224, 62], [304, 62], [304, 72], [224, 72]]],
  [`rotate(${Math.atan(0.75)}) scale(2 0.5) translate(100pt 100pt)`, [[148, 106], [212, 94], [236, 102], [172, 114]]],
  [`translate(100pt 100pt) rotate(${Math.PI / 2}) translate(0pt 400pt)`, [[124, 288], [124, 248], [144, 248], [144, 288]]]
] as const) it(`applies nonzero SVG origin before authored ${transform}`, async () => {
  const pdf = await convert(deck(transform, 50), "command"), control = await convert(deck(""), "command");
  checkCorners(pdf, expected.map(point => [...point]));
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  assert.equal(pdf.extractText().trim(), "Following marker");
  assert.equal(display.paths[0]!.fillAlpha, 0.5);
  assert.equal(display.paths[1]!.strokeAlpha, 0.5);
  assert.equal(display.paths[1]!.strokeWidth, 2);
});

for (const mode of ["cancel", "budget", "invalid", "oversized", "overflow", "skew-empty", "skew-arity", "skew-nan", "skew-infinite", "skew-overflow",
  "matrix()", "matrix(1 0 0 1 0)", "matrix(1 0 0 1 0 0 7)", "matrix(1 0 0 1 0 0",
  "matrix(NaN 0 0 1 0 0)", "matrix(1 Infinity 0 1 0 0)", "matrix(1 0 1e309 1 0 0)",
  "matrix(1 0 0 -Infinity 0 0)", "matrix(1 0 0 1 NaN 0)", "matrix(1 0 0 1 0 1e309)",
  "matrix(1,,0,0,1,0,0)", "matrix(1 0 0 1 0 0,)", "matrix(,1 0 0 1 0 0)",
  "matrix(0x1 0 0 1 0 0)", "matrix(1 0 0 1 0b10 0)", "matrix(1pt 0 0 1 0 0)", "matrix(1 0 0 1 12bogus 0)",
  "matrix(1 0 0 1 0 0) trailing", "translate(1pt) matrix(1 0 0 1 nope 0)"
] as const)
it(`preserves source and existing output on transformed rectangle ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const invalidSkew = {"skew-empty": "skewX()", "skew-arity": "skewX(0.3 0.4)", "skew-nan": "skewX(nope)", "skew-infinite": "skewX(1e999)", "skew-overflow": "scale(1e306) skewX(1.5707963267948966)"};
  const input = deck(mode in invalidSkew ? invalidSkew[mode as keyof typeof invalidSkew] : mode === "invalid" ? "scale(nope)" : mode === "oversized" ? "matrix(1 0 0 1 0 0) ".repeat(300)
    : mode === "overflow" ? "matrix(1e308 0 0 1e308 0 0)" : mode === "cancel" || mode === "budget"
      ? "matrix(2 0 0 0.5 100pt 100pt) skewX(0.3)" : mode);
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
