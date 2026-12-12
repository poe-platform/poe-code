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

// Actual LibreOffice WASM 24.8.8.0.0 PDFs, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No reference runtime in tests.
for (const name of [
  "odp-arc-edge-section-join-default", "odp-arc-edge-section-join-round",
  "odp-arc-edge-section-join-bevel", "odp-arc-edge-section-join-miter",
  "odp-arc-edge-section-equal-0-solid", "odp-sector-equal-adj-45-rot30",
  "odp-sector-equal-adj-135-reflectx"
]) it(`preserves recorded sector join and corner silhouette: ${name}`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-sector-joins/${name}.odp`, import.meta.url))), "command");
  const reference = PdfDocument.load(await readFile(new URL(`./fixtures/odp-sector-joins/${name}-wasm.pdf`, import.meta.url)));
  const page = pdf.getPage(0), oracle = reference.getPage(0);
  const actual = page.evaluateDisplayList().paths[0]!;
  const expected = oracle.evaluateDisplayList().paths.find(path => path.strokeColor?.b === 1)!;
  assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
  assert.equal(actual.lineJoin ?? 0, expected.lineJoin ?? 0);
  assert.deepEqual(actual.fillColor, name.includes("adj") ? undefined : {r: 1, g: 0, b: 0});
  assert.deepEqual(actual.strokeColor, expected.strokeColor);
  assert.ok(Math.abs(actual.strokeWidth! - expected.strokeWidth!) < 0.04);
  assert.equal(actual.segments.at(-1)!.kind, "close");
  const raster = decodePngImage(page.renderToPng({scale: 4}));
  const recorded = decodePngImage(oracle.renderToPng({scale: 4}));
  assert.equal(raster.width, recorded.width);
  assert.equal(raster.height, recorded.height);
  const blue = (data: Uint8Array, at: number) => data[at]! < 100 && data[at + 1]! < 100 && data[at + 2]! > 200;
  let colored = 0, distant = 0;
  for (let y = 3; y < raster.height - 3; y++) for (let x = 3; x < raster.width - 3; x++) {
    const at = (y * raster.width + x) * 4;
    const a = blue(raster.data, at), b = blue(recorded.data, at);
    if (a) colored++;
    if (a === b) continue;
    const other = a ? recorded.data : raster.data;
    let nearby = false;
    for (let dy = -3; dy <= 3 && !nearby; dy++) for (let dx = -3; dx <= 3; dx++) {
      if (blue(other, ((y + dy) * raster.width + x + dx) * 4)) { nearby = true; break; }
    }
    if (!nearby) distant++;
  }
  assert.ok(colored > 1000);
  assert.equal(distant, 0, "blue contour differs beyond 0.75pt");
});

for (const route of ["command", "file"] as const)
for (const equal of [false, true])
it(`isolates inherited, overridden and default sector joins (${route}, equal=${equal})`, async () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  const styles = `<style:style style:family="graphic" style:name="Parent"><style:graphic-properties draw:stroke-linejoin="bevel"/></style:style><style:style style:family="graphic" style:name="Child" style:parent-style-name="Parent"/><style:style style:family="graphic" style:name="Override" style:parent-style-name="Parent"><style:graphic-properties draw:stroke-linejoin="miter"/></style:style>`;
  const shape = (style: string, kind = "section") => `<draw:ellipse draw:style-name="${style}" draw:kind="${kind}" draw:start-angle="0" draw:end-angle="${equal ? 0 : 60}" svg:x="72pt" svg:y="72pt" svg:width="144pt" svg:height="72pt" draw:transform="scale(2 0.5) translate(10pt 20pt)"/>`;
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:styles><style:default-style style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="solid" svg:stroke-color="#0000ff" svg:stroke-width="12pt"/></style:default-style>${styles}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg"><office:body><office:presentation><draw:page>${["Child", "Override", "Default", "Child"].map(style => shape(style)).join("")}${shape("Child", "full")}${equal ? "" : shape("Child", "arc")}</draw:page></office:presentation></office:body></office:document-content>`)
  });
  const page = (await convert(input, route)).getPage(0), paths = page.evaluateDisplayList().paths;
  assert.deepEqual(paths.map(path => path.lineJoin ?? 0), equal ? [2, 0, 1, 2, 0] : [2, 0, 1, 2, 0, 0]);
  for (const path of paths.slice(0, 4)) {
    assert.deepEqual(path.segments, paths[0]!.segments, "join selection preserves geometry");
    assert.deepEqual(path.segments[0], {kind: "move", x: 298, y: page.height - 74});
    assert.deepEqual(path.segments[1], {kind: "line", x: equal ? 442 : 370, y: equal ? page.height - 74 : page.height - (74 - 9 * Math.sqrt(3))});
    assert.equal(path.segments.at(-1)!.kind, "close");
    assert.equal(path.strokeWidth, 12);
    assert.deepEqual(path.fillColor, {r: 1, g: 0, b: 0});
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
  }
  if (!equal) {
    assert.equal(paths.at(-1)!.fillColor, undefined);
    assert.equal(paths.at(-1)!.segments.some(segment => segment.kind === "close"), false);
  }
});
