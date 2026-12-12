import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

async function convert(width: number | undefined, preset: string) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr>
      <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6350000" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/><a:noFill/>
      <a:ln ${width === undefined ? '' : `w="${width}"`}><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:prstDash val="${preset}"/></a:ln>
      </p:spPr></p:sp></p:spTree></p:cSld></p:sld>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
  } finally { await fs.destroy(); }
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, LibreOffice 24.8.8.0.0
// (d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1). Authored and mm100 controls
// produce identical reference PDFs. Keep the complete 500pt repeated pattern.
for (const preset of ["dash", "sysDot"]) for (const width of [2, 6])
for (const metric of ["authored", "mm100"]) it(`aligns PPTX ${preset} at ${width}pt (${metric})`, async () => {
  const emu = metric === "authored" ? width * 12700 : width === 2 ? 25560 : 76320;
  const page = await convert(emu, preset);
  const oracle = PdfDocument.load(new Uint8Array(await readFile(new URL(`./fixtures/pptx-relative-dash/${preset}-${width}.pdf`, import.meta.url)))).getPage(0);
  const paths = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(paths.length, 1);
  const outline = paths[0]!, reference = oracle.evaluateDisplayList().paths.find(path => path.strokeColor)!;
  assert.deepEqual(outline.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(outline.strokeAlpha, 1);
  assert.equal(outline.strokeWidth, Number((emu / 12700).toFixed(6)), "preserves authored stroke thickness");
  assert.deepEqual(outline.segments, [
    {kind: "move", x: 322, y: 396}, {kind: "line", x: 72, y: 396},
    {kind: "line", x: 72, y: 468}, {kind: "line", x: 572, y: 468},
    {kind: "line", x: 572, y: 396}, {kind: "close"}
  ]);
  assert.equal(outline.dashArray!.length, reference.dashArray!.length);
  for (const [index, length] of outline.dashArray!.entries())
    assert.ok(Math.abs(length - reference.dashArray![index]!) < 0.0005, "uses imported width for relative lengths");
  const actual = decodePngImage(page.renderToPng({scale: 4}));
  const expected = decodePngImage(oracle.renderToPng({scale: 4}));
  assert.equal(actual.width, expected.width);
  assert.equal(actual.height, expected.height);
  const blue = (data: Uint8Array, i: number) => data[i]! < 100 && data[i + 1]! < 100 && data[i + 2]! > 200;
  const nearby = (data: Uint8Array, i: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
      if (blue(data, i + (dy * actual.width + dx) * 4)) return true;
    return false;
  };
  let painted = 0, displaced = 0;
  for (let i = 0; i < actual.data.length; i += 4) {
    const a = blue(actual.data, i), b = blue(expected.data, i);
    if (a) painted++;
    if (a && !nearby(expected.data, i) || b && !nearby(actual.data, i)) displaced++;
  }
  assert.ok(painted > 15000);
  // The recorded 6pt normalized control has 33 pixels beyond 0.25pt from
  // contour rounding. Dash drift affects thousands of pixels on this path.
  assert.ok(displaced <= (width === 2 ? 0 : 40), `${displaced} painted positions displaced by more than 0.25pt`);
});

for (const preset of ["solid", "dash", "sysDot"]) for (const width of [undefined, 0, 1])
it(`preserves ${preset} default/zero/sub-metric width ${width}`, async () => {
  const paths = (await convert(width, preset)).evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(paths.length, width === 0 ? 0 : 1);
  if (width === 0) return;
  const outline = paths[0]!;
  assert.equal(outline.strokeWidth, width === undefined ? 1 : 0.000079);
  if (preset === "solid") assert.deepEqual(outline.dashArray ?? [], []);
  else assert.ok(outline.dashArray!.every(length => Number.isFinite(length) && length > 0), "keeps nonzero hairline dashes");
});
