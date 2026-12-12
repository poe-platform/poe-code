import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odp-line-transform/wasm-paths.json" with {type: "json"};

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

function checkEndpoints(pdf: PdfDocument, expected: readonly (readonly number[])[], tolerance = 0.04) {
  const height = pdf.extractPages()[0]!.height;
  const actual = pdf.getPage(0).evaluateDisplayList().paths[0]!.segments.flatMap(segment =>
    segment.kind === "move" || segment.kind === "line" ? [[segment.x, height - segment.y]] : []);
  assert.equal(actual.length, 2);
  for (const [index, point] of expected.entries()) {
    assert.ok(Math.abs(actual[index]![0]! - point[0]!) < tolerance && Math.abs(actual[index]![1]! - point[1]!) < tolerance,
      `incorrect endpoints: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  }
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2.
// Its 1/100 mm source-unit rounding differs by at most 0.04 pt.
for (const [name, expected] of Object.entries(recorded))
for (const route of name === "scale" ? ["command", "file"] as const : ["command"] as const)
it(`matches the recorded line ${name} geometry and uniform outline (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-line-transform/${name}.odp`, import.meta.url))), route);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  checkEndpoints(pdf, expected.endpoints);
  const page = pdf.getPage(0), paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
  assert.ok(Math.abs(paths[0]!.strokeWidth! - expected.width) < 0.02);
  const raster = decodePngImage(page.renderToPng({scale: 2}));
  const [start, end] = expected.endpoints;
  const x = Math.floor(start![0]! + end![0]!), y = Math.floor(start![1]! + end![1]!);
  const offset = (y * raster.width + x) * 4;
  assert.deepEqual([...raster.data.subarray(offset, offset + 3)], [0, 0, 255]);
});

function deck(transform: string, opacity = 100) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="${opacity}%" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt" svg:stroke-opacity="${opacity}%"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:line draw:style-name="G" svg:x1="12pt" svg:y1="24pt" svg:x2="52pt" svg:y2="44pt" draw:transform="${transform}"/><draw:frame svg:x="40pt" svg:y="300pt" svg:width="200pt" svg:height="50pt"><draw:text-box><text:p>Following marker</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
}

for (const [transform, expected] of [
  ["skewX(0) translate(100pt 100pt)", [[112, 124], [152, 144]]],
  ["skewX(0.7853981633974483) translate(100pt 100pt) scale(2 0.5)", [[176, 62], [216, 72]]],
  ["translate(100pt 100pt) scale(2 0.5) skewX(0.7853981633974483)", [[162, 62], [232, 72]]],
  ["matrix(1 0 0 1 0 0)", [[12, 24], [52, 44]]],
  ["matrix(2 0 0 0.5 0 0) translate(100pt 100pt)", [[124, 112], [204, 122]]],
  ["translate(100pt 100pt) matrix(2 0 0 0.5 0 0)", [[224, 62], [304, 72]]],
  ["matrix(1 0.25 0.5 1 72pt 1in)", [[96, 99], [146, 129]]],
  ["matrix(1, 0, 0, 1, 2540, 1270)", [[84, 60], [124, 80]]],
  ["matrix(1e0 0 0 1 +2.54cm -10mm)", [[84, -4.346456692913389], [124, 15.653543307086611]]],
  ["matrix(1 0.25 0.5 1 0 0) scale(2 0.5) translate(100pt 100pt)", [[148, 113.5], [248, 128.5]]],
  [`rotate(${Math.PI / 2}) matrix(1 0.25 0.5 1 100pt 100pt)`, [[118, 94], [118, 59]]],
  [`matrix(1 0.25 0.5 1 0 0) rotate(${Math.PI / 2}) translate(100pt 100pt)`, [[127, 76], [157, 26]]],
  ["matrix(1 0.25 0.5 1 0 0) matrix(2 0 0 0.5 100pt 100pt)", [[148, 113.5], [248, 128.5]]],
  ["scale(2 0.5) translate(100pt 100pt)", [[124, 112], [204, 122]]],
  ["translate(100pt 100pt) scale(2 0.5)", [[224, 62], [304, 72]]],
  [`rotate(${Math.atan(0.75)}) scale(2 0.5) translate(100pt 100pt)`, [[148, 106], [236, 102]]],
  [`translate(100pt 100pt) rotate(${Math.PI / 2}) translate(0pt 400pt)`, [[124, 288], [144, 248]]]
] as const) it(`applies nonzero SVG origin before authored ${transform}`, async () => {
  const pdf = await convert(deck(transform, 50), "command"), control = await convert(deck(""), "command");
  checkEndpoints(pdf, expected.map(point => [...point]));
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  assert.equal(pdf.extractText().trim(), "Following marker");
  assert.equal(display.paths[0]!.strokeAlpha, 0.5);
  assert.equal(display.paths[0]!.strokeWidth, 2);
});

for (const mode of ["cancel", "budget", "invalid", "oversized", "overflow", "skew-empty", "skew-arity", "skew-nan", "skew-infinite", "skew-overflow",
  "matrix()", "matrix(1 0 0 1 0)", "matrix(1 0 0 1 0 0 7)", "matrix(1 0 0 1 0 0",
  "matrix(NaN 0 0 1 0 0)", "matrix(1 Infinity 0 1 0 0)", "matrix(1 0 1e309 1 0 0)",
  "matrix(1 0 0 -Infinity 0 0)", "matrix(1 0 0 1 NaN 0)", "matrix(1 0 0 1 0 1e309)",
  "matrix(1,,0,0,1,0,0)", "matrix(1 0 0 1 0 0,)", "matrix(,1 0 0 1 0 0)",
  "matrix(0x1 0 0 1 0 0)", "matrix(1 0 0 1 0b10 0)", "matrix(1pt 0 0 1 0 0)", "matrix(1 0 0 1 12bogus 0)",
  "matrix(1 0 0 1 0 0) trailing", "translate(1pt) matrix(1 0 0 1 nope 0)"
] as const)
it(`preserves source and existing output on transformed line ${mode}`, async () => {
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
