import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Recorded actual LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No reference runtime in tests.
const reference = JSON.parse(await readFile(new URL("./fixtures/odp-ellipse-section/wasm-paths.json", import.meta.url), "utf8")) as Record<string, {
  rect: number[]; width: number; fill: number[] | null; items: (["l", number[], number[]] | ["c", number[], number[], number[], number[]])[];
}>;
function near(actual: readonly number[], expected: readonly number[], tolerance = 0.04) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]!) < tolerance, `${actual} != ${expected}`));
}

for (const route of ["command", "file"] as const)
for (const name of Object.keys(reference))
it(`retains the recorded ${name} sweep, endpoints and paint (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-section/${name}.odp`, import.meta.url))), route);
  assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  const paths = pdf.getPage(0).evaluateDisplayList().paths;
  assert.equal(paths.length, 1, "ellipse must be retained");
  const path = paths[0]!, expected = reference[name]!, full = name.startsWith("full");
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  assert.deepEqual(path.fillColor, expected.fill ? {r: 1, g: 0, b: 0} : undefined);
  near([path.strokeWidth!], [expected.width]);
  assert.equal(path.strokeAlpha, 1);
  assert.equal(path.segments.some(segment => segment.kind === "close"), true);
  const start = path.segments[0]!;
  assert.equal(start.kind, "move");
  if (start.kind !== "move") return;
  near([start.x, 540 - start.y], expected.items[0]![1]);
  const curves = path.segments.filter(segment => segment.kind === "cubic");
  assert.ok(curves.length <= 12, "bounded cubic geometry");
  const endpoints = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic");
  near([Math.min(...endpoints.map(point => point.x)), Math.min(...endpoints.map(point => 540 - point.y)),
    Math.max(...endpoints.map(point => point.x)), Math.max(...endpoints.map(point => 540 - point.y))], expected.rect);
  // Full ellipses retain their existing quarter curves; partial curves match the
  // recorded 30-degree subdivision, including control points and traversal order.
  if (full) {
    assert.equal(curves.length, 4);
    curves.forEach((curve, i) => near([curve.x, 540 - curve.y], expected.items[i * 3 + 2]!.at(-1) as number[]));
  } else {
    const expectedCurves = expected.items.filter(item => item[0] === "c");
    assert.equal(curves.length, expectedCurves.length);
    curves.forEach((curve, i) => near([curve.x1, 540 - curve.y1, curve.x2, 540 - curve.y2, curve.x, 540 - curve.y], expectedCurves[i]!.slice(2).flat() as number[]));
    assert.equal(path.segments.length, curves.length + 3, "center, radial line, arc and closure");
    const radial = path.segments[1]!;
    assert.equal(radial.kind, "line");
    if (radial.kind !== "line") return;
    near([radial.x, 540 - radial.y], expected.items[0]![2]);
    const last = expected.items.at(-1)!;
    near([endpoints.at(-1)!.x, 540 - endpoints.at(-1)!.y], last[1]);
    near([start.x, 540 - start.y], last[2]);
    assert.equal(path.segments.at(-1)!.kind, "close");
  }
});

function deck(attributes = "", paint = "", start = "0", end = "90") {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style><style:style style:name="Parent" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="2pt"/></style:style><style:style style:name="Sector" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties ${paint}/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:ellipse draw:style-name="Sector" draw:kind="section" draw:start-angle="${start}" draw:end-angle="${end}" svg:x="72pt" svg:y="72pt" ${attributes || 'svg:width="144pt" svg:height="72pt"'}/><draw:ellipse draw:style-name="Parent" svg:x="300pt" svg:y="72pt" svg:width="144pt" svg:height="72pt"/><draw:frame draw:style-name="Neutral" svg:x="40pt" svg:y="300pt" svg:width="200pt" svg:height="50pt"><draw:text-box><text:p>Following marker</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
}

for (const end of ["90", "0"])
for (const [paint, fill, stroke] of [
  ['draw:opacity="25%" svg:stroke-opacity="50%"', 0.25, 0.5],
  ['draw:fill="none"', 0, 1],
  ['draw:stroke="none"', 1, 0],
  ['svg:stroke-opacity="0%"', 1, 0],
  ['draw:opacity="0%"', 0, 1],
  ['draw:fill="none" draw:stroke="none"', 0, 0]
] as const)
it(`retains sector paint and isolates subsequent shapes (0/${end}, ${paint})`, async () => {
  const pdf = await convert(deck("", paint, "0", end));
  assert.equal(pdf.extractText().trim(), "Following marker");
  const paths = pdf.getPage(0).evaluateDisplayList().paths;
  const sectors = paths.slice(0, -1);
  assert.equal(sectors.length, fill && stroke && stroke < 1 ? 2 : fill || stroke ? 1 : 0);
  assert.equal(sectors.some(path => path.fillColor !== undefined), fill > 0);
  assert.equal(sectors.some(path => path.strokeColor !== undefined), stroke > 0);
  for (const path of sectors) {
    assert.deepEqual(path.segments[0], {kind: "move", x: 144, y: pdf.extractPages()[0]!.height - 108});
    assert.equal(path.segments[1]!.kind, "line");
    assert.equal(path.segments.at(-1)!.kind, "close");
    if (path.fillColor) { assert.deepEqual(path.fillColor, {r: 1, g: 0, b: 0}); assert.equal(path.fillAlpha, fill); }
    if (path.strokeColor) { assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1}); assert.equal(path.strokeAlpha, stroke); }
  }
  const following = paths.at(-1)!;
  assert.deepEqual(following.fillColor, {r: 1, g: 0, b: 0});
  assert.deepEqual(following.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(following.strokeAlpha, 1);
  assert.equal(following.fillAlpha, 1);
});

for (const mode of ["negative", "malformed", "missing", "angle", "budget", "cancel"] as const)
it(`preserves source and existing output atomically on sector ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const input = deck(mode === "negative" ? 'svg:width="-144pt" svg:height="72pt"' : mode === "malformed" ? 'svg:width="oops" svg:height="72pt"' : mode === "missing" ? 'svg:height="72pt"' : "", "", mode === "angle" ? "Infinity" : "0");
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

it("normalizes wrapped angles without adding revolutions", async () => {
  const reference = await convert(deck("", "", "30", "270"));
  const wrapped = await convert(deck("", "", "-330", "990"));
  assert.deepEqual(wrapped.getPage(0).evaluateDisplayList().paths, reference.getPage(0).evaluateDisplayList().paths);
});

it("retains the radius for wrapped equal sector angles", async () => {
  const pdf = await convert(deck("", "", "90", "450"));
  const paths = pdf.getPage(0).evaluateDisplayList().paths;
  assert.equal(paths.length, 2, "sector radius and following full ellipse are painted");
  const height = pdf.extractPages()[0]!.height;
  assert.deepEqual(paths[0]!.segments, [
    {kind: "move", x: 144, y: height - 108},
    {kind: "line", x: 144, y: height - 72},
    {kind: "close"}
  ]);
  assert.deepEqual(paths[0]!.fillColor, {r: 1, g: 0, b: 0});
});

for (const end of ["90", "0"])
it(`transforms sector geometry without transforming its stroke or following shapes (0/${end})`, async () => {
  const pdf = await convert(deck('svg:width="144pt" svg:height="72pt" draw:transform="scale(2 0.5) translate(10pt 20pt)"', "", "0", end));
  const control = await convert(deck("", "", "0", end));
  const paths = pdf.getPage(0).evaluateDisplayList().paths, original = control.getPage(0).evaluateDisplayList().paths;
  const points = paths[0]!.segments.filter(segment => segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic");
  const expected = original[0]!.segments.filter(segment => segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic");
  const height = pdf.extractPages()[0]!.height;
  points.forEach((point, i) => near([point.x, height - point.y], [expected[i]!.x * 2 + 10, (height - expected[i]!.y) * 0.5 + 20]));
  assert.equal(paths[0]!.strokeWidth, 2);
  assert.deepEqual(paths[1], original[1]);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs, control.getPage(0).evaluateDisplayList().glyphs);
});
