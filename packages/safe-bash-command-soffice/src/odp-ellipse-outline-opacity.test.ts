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

function pixel(raster: ReturnType<typeof decodePngImage>, x: number, y: number) {
  const offset = (y * raster.width + x) * 4;
  return [...raster.data.subarray(offset, offset + 3)];
}

for (const route of ["command", "file"] as const)
for (const [name, opacity] of [["stroke0", 0], ["stroke25", 0.25], ["stroke50", 0.5], ["stroke100", 1], ["mixed", 0.75], ["inherited", 0.5]] as const)
it(`renders recorded ellipse outline ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-ellipse-outline-opacity/${name}.odp`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0);
  assert.deepEqual(pdf.extractPages().map(p => [p.width, p.height]), [[720, 540]]);
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  const paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(paths.length, opacity === 0 ? 0 : 1);
  if (opacity > 0) {
    assert.deepEqual(paths[0]!.strokeColor, {r: 0, g: 0, b: 1});
    assert.equal(paths[0]!.strokeWidth, 6);
    assert.equal(paths[0]!.strokeAlpha, opacity);
    assert.deepEqual(paths[0]!.segments[0], {kind: "move", x: 144, y: 396});
    assert.equal(paths[0]!.segments.filter(segment => segment.kind === "cubic").length, 4);
  }
  const raster = decodePngImage(page.renderToPng({scale: 2}));
  const remaining = Math.round(255 * (1 - opacity));
  // Recorded LibreOffice WASM 24.8.8.0.0 pixels, independently decoded from
  // its transparency groups. Keep precise authored 25%, not WASM's 26%.
  assert.deepEqual(pixel(raster, 435, 216), [remaining, remaining, 255], "outer half of outline");
  const inner = pixel(raster, 429, 216);
  const expected = name === "mixed" ? [64, 48, 239] : [remaining, remaining, 255];
  expected.forEach((value, channel) => assert.ok(Math.abs(inner[channel]! - value) <= 1, `${inner} != ${expected}`));
  const center = pixel(raster, 288, 216);
  const fill = name === "mixed" ? [255, 192, 192] : [255, 255, 255];
  fill.forEach((value, channel) => assert.ok(Math.abs(center[channel]! - value) <= 1, `${center} != ${fill}`));
  assert.deepEqual(pixel(raster, 144, 144), [255, 255, 255], "ellipse corner stays clear");
});

function deck(alpha: string, inherited = false) {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text">
      <office:automatic-styles>
        <style:default-style style:family="graphic"><style:graphic-properties ${inherited ? `svg:stroke-opacity="${alpha}"` : ''}/></style:default-style>
        <style:style style:name="Half" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:opacity="25%" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="6pt" ${inherited ? '' : `svg:stroke-opacity="${alpha}"`}/></style:style>
        <style:style style:name="Opaque" style:family="graphic" style:parent-style-name="Half"><style:graphic-properties draw:opacity="100%" svg:stroke-opacity="100%"/></style:style>
        <style:style style:name="Text" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style>
      </office:automatic-styles>
      <office:body><office:presentation><draw:page>
        <draw:ellipse draw:style-name="Half" svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="72pt"/>
        <draw:ellipse draw:style-name="Opaque" svg:x="300pt" svg:y="72pt" svg:width="144pt" svg:height="72pt"/>
        <draw:frame draw:style-name="Text" svg:x="72pt" svg:y="200pt" svg:width="300pt" svg:height="100pt"><draw:text-box><text:p>Following text</text:p></draw:text-box></draw:frame>
      </draw:page></office:presentation></office:body>
    </office:document-content>`)});
}

for (const inherited of [false, true]) it(`restores opaque ellipse and text after independent alpha, default style=${inherited}`, async () => {
  const pdf = await convert(deck("50%", inherited), "command");
  const opaque = await convert(deck("100%", inherited), "command");
  const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 2}));
  const control = decodePngImage(opaque.getPage(0).renderToPng({scale: 2}));
  assert.deepEqual(pixel(raster, 435, 216), [128, 128, 255]);
  assert.deepEqual(pixel(raster, 885, 216), [0, 0, 255]);
  assert.deepEqual(pixel(raster, 744, 216), [255, 0, 0]);
  assert.equal(pdf.extractText().trim(), "Following text");
  assert.deepEqual(raster.data.subarray(390 * raster.width * 4), control.data.subarray(390 * control.width * 4), "following text pixels remain opaque and positioned identically");
  assert.ok(raster.data.subarray(390 * raster.width * 4).some(byte => byte === 0), "text is visibly painted");
});

for (const mode of ["cancel", "budget", "101%", "-1%", "NaN%", "0.5"] as const)
it(`keeps ellipse outline output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), failure = new Error("cancelled");
  const invalid = mode !== "cancel" && mode !== "budget", input = deck(invalid ? mode : "50%");
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      return fs.publish!(...args);
    }};
    let diagnostic = "";
    const conversion = runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    if (invalid) {
      assert.notEqual((await conversion).exitCode, 0);
      assert.ok(diagnostic.includes("Invalid ODP ellipse stroke opacity"), diagnostic);
    } else await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await fs.destroy(); }
});
