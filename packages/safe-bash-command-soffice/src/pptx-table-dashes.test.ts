import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8 arrays, rounded to points (within 0.0002pt).
const patterns = {solid: [], dash: [8, 2.5], dot: [0.5, 1], dashDot: [8, 2.5, 2.5, 2.5]};
// Center-line occupancy from the supplied WASM PDFs at x=80.125+i/2pt,
// y=72.125pt, entirely inside the first straight horizontal segment.
const referenceInk: Record<string, string> = {
  solid: "11111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111",
  dash: "00011111111111111110000011111111111111110000011111111111111110000011111111111111110000011111111111111110000011111111111111110000",
  dot: "10010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010010",
  dashDot: "00011111000001111111111111111000001111100000111111111111111100000111110000011111111111111110000011111000001111111111111111000001"
};
// Recorded from the same WASM PDFs, beyond the second cell's start.
const laterInk: Record<string, string> = {
  dash: "11111111111111000001111111111111111000001111111111111111000001111111111111111000001111111111111111000001111111111111111000001111",
  dot: "01001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001",
  dashDot: "00011111111111111110000011111000001111111111111111000001111100000111111111111111100000111110000011111111111111110000011111000001"
};
const verticalInk: Record<string, string> = {
  dash: "111111000001111111111111111000001111111111111111000001111111111111111000001111111111111111000001",
  dot: "001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001001",
  dashDot: "111000001111111111111111000001111100000111111111111111100000111110000011111111111111110000011111"
};
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0);
  } finally { await fs.destroy(); }
}
function cell(pattern: string, width: number, edge = "lnT", hidden = false) {
  return `<a:tc><a:txBody><a:p/></a:txBody><a:tcPr>${["lnL", "lnR", "lnT", "lnB"].map(side => `<a:${side} w="${width}">${side === edge && !hidden ? '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>' : '<a:noFill/>'}<a:prstDash val="${pattern}"/></a:${side}>`).join("")}</a:tcPr></a:tc>`;
}
function deck(cells: string) {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:graphicFrame><p:xfrm><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="914400"/></p:xfrm><a:tbl><a:tr h="914400">${cells}</a:tr></a:tbl></p:graphicFrame></p:sld>`)
  });
}
for (const [pattern, expected] of Object.entries(patterns)) {
  it(`preserves the supplied ${pattern} table border pattern`, async () => {
    const page = await convert(new Uint8Array(readFileSync(new URL(`./fixtures/pptx-table-border-${pattern}.pptx`, import.meta.url))));
    const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor?.r === 1 && path.strokeColor.g === 0);
    assert.ok(strokes.length);
    for (const path of strokes) assert.deepEqual(path.dashArray ?? [], expected);
    const raster = decodePngImage(page.renderToPng({scale: 4}));
    const ink = Array.from({length: 128}, (_, i) => raster.data[(288 * raster.width + 320 + i * 2) * 4 + 1]! < 128 ? "1" : "0").join("");
    assert.equal(ink, referenceInk[pattern]);
    if (pattern !== "solid") {
      const later = Array.from({length: 128}, (_, i) => raster.data[(288 * raster.width + 960 + i * 2) * 4 + 1]! < 128 ? "1" : "0").join("");
      assert.equal(later, laterInk[pattern], "continuous horizontal phase across cells");
      const vertical = Array.from({length: 96}, (_, i) => raster.data[((640 + i * 2) * raster.width + 288) * 4 + 1]! < 128 ? "1" : "0").join("");
      assert.equal(vertical, verticalInk[pattern], "continuous top-to-bottom phase across rows");
    }
  });
  for (const width of [12700, 38100]) it(`renders ${pattern} gaps at ${width} EMU independently of corners`, async () => {
    const page = await convert(deck(cell(pattern, width)));
    const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
    assert.equal(strokes.length, 1);
    assert.deepEqual(strokes[0]!.dashArray ?? [], expected);
    assert.equal(strokes[0]!.strokeWidth, width === 12700 ? 0.85 : 2.65);
    const raster = decodePngImage(page.renderToPng({scale: 4}));
    // Sample centers of runs along the straight top edge; no corner joins exist.
    const samples = pattern === "solid" ? [[20, true], [30, true]] : pattern === "dot"
      ? [[15.25, true], [16, false], [18.25, true], [19, false]]
      : pattern === "dash" ? [[23, true], [30, false], [34, true], [41, false]]
      : [[33, true], [40, false], [42.5, true], [45, false]];
    for (const [distance, painted] of samples) {
      const offset = (288 * raster.width + Math.floor((72 + Number(distance)) * 4)) * 4;
      assert.equal(raster.data[offset + 1]! < 128, painted, `${pattern} at ${distance}pt`);
    }
  });
}
it("noFill suppresses a patterned edge", async () => {
  const page = await convert(deck(cell("dash", 38100, "lnT", true)));
  assert.equal(page.evaluateDisplayList().paths.filter(path => path.strokeColor).length, 0);
});

for (const hidden of [false, true]) it(`retains the winning shared edge pattern beside ${hidden ? "noFill" : "a thinner border"}`, async () => {
  const page = await convert(deck(cell("dashDot", 38100, "lnR") + cell("dot", 12700, "lnL", hidden)));
  const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, 1);
  assert.deepEqual(strokes[0]!.dashArray, patterns.dashDot);
  assert.equal(strokes[0]!.strokeWidth, 2.65);
});

for (const failure of ["budget", "cancel"] as const) it(`keeps patterned source and existing output intact on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck(cell("dashDot", 38100)), previous = new TextEncoder().encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel patterned table conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await backing.destroy(); }
});

for (const width of [12700, 38100]) {
  it(`joins matching patterned cells at ${width} EMU`, async () => {
    const page = await convert(deck(cell("dash", width).repeat(3)));
    const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
    assert.equal(strokes.length, 1);
    assert.deepEqual(strokes[0]!.segments, [{kind: "move", x: 72, y: 468}, {kind: "line", x: 360, y: 468}]);
  });
  for (const middle of [cell("dash", width, "lnT", true), cell("dot", width), cell("dash", width === 12700 ? 38100 : 12700)]) {
    it(`restarts phase across a gap or style change at ${width} EMU`, async () => {
      const page = await convert(deck(cell("dash", width) + middle + cell("dash", width)));
      const strokes = page.evaluateDisplayList().paths.filter(path => path.strokeColor);
      const last = strokes.at(-1)!;
      assert.deepEqual(last.dashArray, patterns.dash);
      assert.equal(last.dashPhase ?? 0, 0);
      assert.deepEqual(last.segments, [{kind: "move", x: 264, y: 468}, {kind: "line", x: 360, y: 468}]);
    });
  }
}
