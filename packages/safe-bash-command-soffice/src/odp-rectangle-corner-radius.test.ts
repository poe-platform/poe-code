import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odp-rectangle-corner-radius/wasm-curves.json" with {type: "json"};

async function fixture(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/odp-rectangle-corner-radius/${name}.odp`, import.meta.url)));
}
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

// Recorded LibreOffice WASM 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2).
// Compare every cubic control point, allowing its hundredth-mm length rounding.
for (const route of ["command", "file"] as const)
for (const [name, expected] of Object.entries(recorded))
it(`preserves the recorded rounded rectangle ${name} (${route})`, async () => {
  const pdf = await convert(await fixture(name), route), page = pdf.getPage(0);
  assert.deepEqual(pdf.extractPages().map(p => [p.width, p.height]), [[720, 540]]);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  const control = await convert(await fixture("stroke-0"), route);
  const display = page.evaluateDisplayList();
  assert.deepEqual(display.glyphs, control.getPage(0).evaluateDisplayList().glyphs);
  assert.equal(display.paths.length, 1);
  const path = display.paths[0]!;
  assert.deepEqual(path.fillColor, name.startsWith("stroke") ? {r: 1, g: 0, b: 0} : undefined);
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(path.strokeWidth, 2);
  const curves = [];
  let previous = [0, 0];
  for (const segment of path.segments) {
    if (segment.kind === "cubic") curves.push([previous, [segment.x1, 540 - segment.y1], [segment.x2, 540 - segment.y2], [segment.x, 540 - segment.y]]);
    if (segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic") previous = [segment.x, 540 - segment.y];
  }
  assert.equal(curves.length, expected.length, "four rounded corners must survive conversion");
  curves.forEach((curve, i) => curve.flat().forEach((value, j) => assert.ok(Math.abs(value - expected[i]!.flat()[j]!) < 0.04, `curve ${i} coordinate ${j}: ${value} != ${expected[i]!.flat()[j]}`)));
  if (!expected.length) assert.deepEqual(path.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
  const raster = decodePngImage(page.renderToPng({scale: 2}));
  const pixel = (x: number, y: number) => [...raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
  assert.deepEqual(pixel(144, 144), expected.length ? [255, 255, 255] : [0, 0, 255], "corner paint changes with radius");
  assert.deepEqual(pixel(288, 216), name.startsWith("stroke") ? [255, 0, 0] : [255, 255, 255], "fill remains independent of outline");
  for (const [x, y] of [[144, 216], [432, 216], [288, 144], [288, 288]]) assert.deepEqual(pixel(x!, y!), [0, 0, 255], "authored bounds remain unchanged");
});

for (const mode of ["cancel", "budget"] as const) it(`keeps rounded rectangle output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const input = await fixture("stroke-60");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      return fs.publish!(...args);
    }};
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
