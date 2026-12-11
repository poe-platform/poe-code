import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function table(x: number, y: number, width: number, label = "CELL", rows = 2) {
  return `<p:graphicFrame><p:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${width * 12700}" cy="${rows * 22 * 12700}"/></p:xfrm><a:graphic><a:graphicData><a:tbl>`
    + Array.from({length: rows}, (_, row) => `<a:tr h="279400"><a:tc><a:txBody><a:p><a:r><a:t>${label}${row}</a:t></a:r></a:p></a:txBody></a:tc></a:tr>`).join("")
    + "</a:tbl></a:graphicData></a:graphic></p:graphicFrame>";
}
function deck(width: number, height: number, content: string) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode(`<p:presentation><p:sldSz cx="${width * 12700}" cy="${height * 12700}"/></p:presentation>`),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${content}</p:spTree></p:cSld></p:sld>`)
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
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0);
  } finally { await fs.destroy(); }
}

it("places the original 4:3 table frame one inch from the top and left", async () => {
  const page = await convert(new Uint8Array(readFileSync(new URL("./fixtures/pptx-table-2x2.pptx", import.meta.url))));
  assert.equal(page.width, 720); assert.equal(page.height, 540);
  const header = page.evaluateDisplayList().paths.find(path => path.strokeColor && path.segments.some(segment => segment.kind === "rect"));
  const bounds = header?.segments.find(segment => segment.kind === "rect");
  assert.ok(bounds);
  assert.equal(bounds.x, 72); assert.equal(bounds.y + bounds.height, 468); assert.equal(bounds.width, 288);
});

for (const [width, height] of [[720, 540], [960, 540]] as const) {
  it(`preserves authored table bounds and translation on a ${width}x${height} slide`, async () => {
    const base = await convert(deck(width, height, table(72, 72, 360)));
    const moved = await convert(deck(width, height, table(180, 144, 360)));
    assert.equal(base.width, width); assert.equal(base.height, height);
    for (const [page, x, y] of [[base, 72, 72], [moved, 180, 144]] as const) {
      const header = page.evaluateDisplayList().paths.find(path => path.strokeColor && path.segments.some(segment => segment.kind === "rect"));
      assert.deepEqual(header?.segments.find(segment => segment.kind === "rect"), {kind: "rect", x, y: height - y - 22, width: 360, height: 22});
    }
    const before = base.evaluateDisplayList().glyphs, after = moved.evaluateDisplayList().glyphs;
    assert.ok(before.length > 0); assert.equal(after.length, before.length);
    for (let i = 0; i < before.length; i++) {
      assert.equal(after[i]!.unicode, before[i]!.unicode);
      assert.ok(Math.abs(after[i]!.matrix[4] - before[i]!.matrix[4] - 108) < 0.001);
      assert.ok(Math.abs(after[i]!.matrix[5] - before[i]!.matrix[5] + 72) < 0.001);
    }
  });

  it(`keeps separate table positions independent of earlier content on a ${width}x${height} slide`, async () => {
    const text = '<p:sp><p:spPr><a:xfrm><a:off x="914400" y="4572000"/><a:ext cx="4572000" cy="914400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>TEXT</a:t></a:r></a:p></p:txBody></p:sp>';
    const page = await convert(deck(width, height, text + table(72, 300, 360, "FIRST") + table(6, 12, 80, "SECOND")));
    const headers = page.evaluateDisplayList().paths.filter(path => path.strokeColor && path.segments.some(segment => segment.kind === "rect")).map(path => path.segments.find(segment => segment.kind === "rect"));
    assert.deepEqual([headers[0], headers[2]], [
      {kind: "rect", x: 72, y: height - 322, width: 360, height: 22},
      {kind: "rect", x: 6, y: height - 34, width: 80, height: 22}
    ]);
    assert.equal(page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "TEXTFIRST0FIRST1SECOND0SECOND1");
  });
}

for (const [x, y] of [[-12, -10], [700, 530]] as const) it(`clips the page without moving a table at ${x},${y}`, async () => {
  const page = await convert(deck(720, 540, table(x, y, 100)));
  const header = page.evaluateDisplayList().paths.find(path => path.strokeColor && path.segments.some(segment => segment.kind === "rect"));
  assert.deepEqual(header?.segments.find(segment => segment.kind === "rect"), {kind: "rect", x, y: 540 - y - 22, width: 100, height: 22});
  const raster = decodePngImage(page.renderToPng({scale: 1}));
  assert.equal(raster.width, 720); assert.equal(raster.height, 540);
  const px = x < 0 ? 88 : 700, py = y < 0 ? 2 : 532;
  assert.notDeepEqual(Array.from(raster.data.subarray((py * 720 + px) * 4, (py * 720 + px + 1) * 4)), [255, 255, 255, 255]);
});

it("skips fully off-page rows while preserving the visible rows' original coordinates", async () => {
  const page = await convert(deck(720, 540, table(72, -1000, 100, "ROW", 100)));
  const rectangles = page.evaluateDisplayList().paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.equal(rectangles.length, 25);
  assert.deepEqual(rectangles[0], {kind: "rect", x: 72, y: 528, width: 100, height: 22});
  assert.deepEqual(rectangles.at(-1), {kind: "rect", x: 72, y: 0, width: 100, height: 22});
  assert.equal(page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), Array.from({length: 25}, (_, row) => `ROW${row + 45}`).join(""));
});

it("rejects non-finite table coordinates atomically without changing the source", async () => {
  const fs = createMemoryFuseFileSystem(), previous = encode("previous PDF");
  const input = deck(720, 540, table(72, 72, 100).replace('x="914400"', `x="${"9".repeat(400)}"`));
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await fs.destroy(); }
});
