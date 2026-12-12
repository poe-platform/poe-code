import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const edges = ["lnL", "lnR", "lnT", "lnB"];
const solid = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const border = (edge: string, color: string, width = 38100) => `<a:${edge} w="${width}">${color === "none" ? "<a:noFill/>" : solid(color)}</a:${edge}>`;
const cell = (paint: string) => `<a:tc><a:txBody><a:p><a:r><a:t>CELL</a:t></a:r></a:p></a:txBody><a:tcPr>${solid("FFFFFF")}${paint}</a:tcPr></a:tc>`;
function deck(rows: string[]) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:graphicFrame><p:xfrm><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="1828800"/></p:xfrm><a:tbl>${rows.map(row => `<a:tr h="914400">${row}</a:tr>`).join("")}</a:tbl></p:graphicFrame></p:sld>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pptx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

it("honors the supplied noFill and red cell borders without changing cell fills or text", async () => {
  const none = await convert(new Uint8Array(readFileSync(new URL("./fixtures/pptx-table-border-none.pptx", import.meta.url))));
  const red = await convert(new Uint8Array(readFileSync(new URL("./fixtures/pptx-table-border-red.pptx", import.meta.url))));
  assert.deepEqual(none.paths.filter(path => path.strokeColor), []);
  const strokes = red.paths.filter(path => path.strokeColor);
  assert.ok(strokes.length > 0);
  for (const path of strokes) {
    assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    // LibreOffice WASM reference: 2.65006pt for the authored 38100 EMU.
    assert.ok(Math.abs(path.strokeWidth - 2.65006) < 0.001, String(path.strokeWidth));
  }
  assert.deepEqual(red.glyphs, none.glyphs);
  assert.deepEqual(red.paths.filter(path => path.fillColor), none.paths.filter(path => path.fillColor));
  assert.equal(red.glyphs.map(glyph => glyph.unicode).join(""), "Cell 11Cell 12Cell 21Cell 22");
});

for (const hidden of edges) it(`preserves other authored edges when ${hidden} is explicitly noFill`, async () => {
  const display = await convert(deck([cell(edges.map(edge => border(edge, edge === hidden ? "none" : "FF0000")).join(""))]));
  const strokes = display.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, 3);
  assert.ok(strokes.every(path => path.strokeColor?.r === 1 && path.strokeColor.g === 0));
  const expected = [
    [{kind: "move", x: 72, y: 396}, {kind: "line", x: 72, y: 468}],
    [{kind: "move", x: 360, y: 396}, {kind: "line", x: 360, y: 468}],
    [{kind: "move", x: 72, y: 468}, {kind: "line", x: 360, y: 468}],
    [{kind: "move", x: 72, y: 396}, {kind: "line", x: 360, y: 396}]
  ];
  for (const [i, edge] of edges.entries())
    assert.equal(strokes.some(path => JSON.stringify(path.segments) === JSON.stringify(expected[i])), edge !== hidden, edge);
});

it("retains independent edge colors and the reference width conversion", async () => {
  const display = await convert(deck([cell(border("lnL", "FF0000", 12700) + border("lnR", "00FF00", 25400) + border("lnT", "0000FF", 38100) + border("lnB", "000000", 50800))]));
  const strokes = display.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, 4);
  for (const [color, width] of [[{r: 1, g: 0, b: 0}, 0.85], [{r: 0, g: 1, b: 0}, 1.75], [{r: 0, g: 0, b: 1}, 2.65], [{r: 0, g: 0, b: 0}, 3.5]] as const)
    assert.equal(strokes.find(path => JSON.stringify(path.strokeColor) === JSON.stringify(color))?.strokeWidth, width);
});

it("applies a shared-edge override without redrawing the neighboring fallback grid", async () => {
  const display = await convert(deck([cell(border("lnR", "FF0000")) + cell(border("lnB", "00FF00")), cell(border("lnR", "none")) + cell("")]));
  const strokes = display.paths.filter(path => path.strokeColor);
  const red = strokes.filter(path => path.strokeColor?.r === 1 && path.strokeColor.g === 0);
  const green = strokes.filter(path => path.strokeColor?.g === 1 && path.strokeColor.r === 0);
  assert.equal(red.length, 1); assert.equal(green.length, 1);
  assert.deepEqual(red[0]!.segments, [{kind: "move", x: 216, y: 396}, {kind: "line", x: 216, y: 468}]);
  assert.deepEqual(green[0]!.segments, [{kind: "move", x: 216, y: 396}, {kind: "line", x: 360, y: 396}]);
  assert.equal(strokes.length, 11, "12 distinct 2x2 cell edges, with one suppressed");
});

it("keeps a neighboring authored border visible beside noFill and suppresses zero-width edges", async () => {
  const hidden = edges.map(edge => border(edge, "none")).join("");
  const display = await convert(deck([
    cell(hidden) + cell(border("lnL", "00FF00") + border("lnR", "FF0000", 0) + border("lnT", "FF0000", 0) + border("lnB", "FF0000", 0))
  ]));
  const strokes = display.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, 1);
  assert.deepEqual(strokes[0]!.strokeColor, {r: 0, g: 1, b: 0});
  assert.deepEqual(strokes[0]!.segments, [{kind: "move", x: 216, y: 396}, {kind: "line", x: 216, y: 468}]);
});

it("changes only the selected outer edge when the other cell edges are unspecified", async () => {
  const display = await convert(deck([cell(border("lnT", "none")) + cell("")]));
  const strokes = display.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, 6, "the other six distinct edges retain their fallback paint");
  assert.ok(strokes.every(path => path.strokeColor?.r !== 1));
  assert.ok(!strokes.some(path => JSON.stringify(path.segments) === JSON.stringify([
    {kind: "move", x: 72, y: 468}, {kind: "line", x: 216, y: 468}
  ])));
});

for (const failure of ["budget", "cancel"] as const) it(`keeps bordered input and existing output intact on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck([cell(edges.map(edge => border(edge, "FF0000")).join(""))]), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel bordered table conversion"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
