import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odp-skewy/wasm-paths.json" with {type: "json"};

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

function checkShape(pdf: PdfDocument, expected: readonly (readonly number[])[], width = 2) {
  const page = pdf.getPage(0), height = pdf.extractPages()[0]!.height, paths = page.evaluateDisplayList().paths;
  assert.equal(paths.length, 1);
  const path = paths[0]!;
  const actual = path.segments.flatMap(segment => {
    if (segment.kind === "rect") return [[segment.x, height - segment.y], [segment.x, height - segment.y - segment.height],
      [segment.x + segment.width, height - segment.y - segment.height], [segment.x + segment.width, height - segment.y]];
    return segment.kind === "move" || segment.kind === "line" ? [[segment.x, height - segment.y]] : [];
  });
  assert.equal(actual.length, expected.length);
  const near = (point: readonly number[], target: readonly number[]) => Math.abs(point[0]! - target[0]!) < 0.04 && Math.abs(point[1]! - target[1]!) < 0.04;
  const first = actual.findIndex(point => near(point, expected[0]!));
  assert.ok(first >= 0, `missing first point in ${JSON.stringify(actual)}`);
  for (const [index, point] of expected.entries()) assert.ok(near(actual[(first + index) % actual.length]!, point),
    `incorrect shape geometry: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  assert.ok(Math.abs(path.strokeWidth! - width) < 0.02);
  if (expected.length === 4) assert.deepEqual(path.fillColor, {r: 1, g: 0, b: 0});
  else assert.equal(path.fillColor, undefined);
}

// Actual LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2.
// Compact recorded corner/endpoint coordinates in top-left page points;
// tolerance covers its 1/100 mm source-unit rounding.
for (const route of ["command", "file"] as const) for (const [name, expected] of Object.entries(recorded))
it(`matches recorded skewY ${name} geometry and style (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-skewy/${name}.odp`, import.meta.url))), route);
  checkShape(pdf, expected.points, expected.width);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
});

function deck(shape: "rect" | "line", transform: string) {
  const geometry = shape === "rect" ? 'svg:x="12pt" svg:y="24pt" svg:width="40pt" svg:height="20pt"'
    : 'svg:x1="12pt" svg:y1="24pt" svg:x2="52pt" svg:y2="44pt"';
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="Text" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style><style:style style:name="G" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:${shape} draw:style-name="G" ${geometry} draw:transform="${transform}"/><draw:frame draw:style-name="Text" svg:x="40pt" svg:y="300pt" svg:width="200pt" svg:height="50pt"><draw:text-box><text:p>Following marker</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
}

// A second angle with an exactly known shear of 1/2, independent of the 0.3-radian oracle.
const angle = Math.atan(0.5);
for (const shape of ["rect", "line"] as const) for (const [transform, corners] of [
  [`skewY(${angle}) translate(100pt 100pt)`, [[112, 118], [152, 98], [152, 118], [112, 138]]],
  [`translate(100pt 100pt) skewY(${angle})`, [[112, 68], [152, 48], [152, 68], [112, 88]]],
  [`skewY(${angle}) scale(2 0.5) translate(100pt 100pt)`, [[124, 109], [204, 99], [204, 109], [124, 119]]],
  [`scale(2 0.5) skewY(${angle}) translate(100pt 100pt)`, [[124, 100], [204, 60], [204, 70], [124, 110]]],
  [`skewY(${-angle}) translate(100pt 100pt)`, [[112, 130], [152, 150], [152, 170], [112, 150]]],
  [`skewY(${angle}) skewY(${-angle})`, [[12, 24], [52, 24], [52, 44], [12, 44]]]
] as const) it(`composes ${shape} ${transform} in authored order`, async () => {
  const pdf = await convert(deck(shape, transform), "command"), control = await convert(deck(shape, ""), "command");
  checkShape(pdf, shape === "rect" ? corners : [corners[0], corners[2]]);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  assert.equal(pdf.extractText().trim(), "Following marker");
});

for (const shape of ["rect", "line"] as const) for (const mode of [
  "cancel", "budget", "oversized", "overflow", "skewY()", "skewY(0.3 0.4)", "skewY(0.3", "skewY(NaN)",
  "skewY(Infinity)", "skewY(-Infinity)", "skewY(1e309)", "skewY(0.3deg)", "skewY(nope)", "skewY(0x1)",
  "skewY(,0.3)", "skewY(0.3,)", "skewY(0.3,,)", "skewY(0.3) trailing", "translate(10pt) skewY(nope)"
]) it(`preserves source and existing output for ${shape} skewY ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const transform = mode === "oversized" ? "skewY(0.3) ".repeat(400) : mode === "overflow" ? "skewY(0.3) scale(1e308)"
    : mode === "cancel" || mode === "budget" ? "skewY(0.3) translate(100pt 100pt)" : mode;
  const input = deck(shape, transform);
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
