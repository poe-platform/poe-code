import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "", size = 18, family = "Arial", color = "000000") =>
  `<a:r><a:rPr sz="${size * 100}" ${properties}><a:latin typeface="${family}"/><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r>`;
const deck = (paragraph: string, width = 288) => createStoredZipArchive({
  "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
  "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="${width * 12700}" cy="5080000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" wrap="square"/><a:p>${paragraph}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
});
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number, tolerance = 0.002) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
// Supplied LibreOffice WASM PDFs: relative origins, independent of box placement.
for (const size of [18, 24]) for (const pair of ["ta", "hh"]) it(`matches Arial ${size}pt ${pair} WASM glyph origins`, async () => {
  const display = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-kern-arial${size}-${pair}.pptx`, import.meta.url))), "command");
  const glyphs = display.glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), pair === "ta" ? "Ta" : "HH");
  near(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4], pair === "ta" ? size === 18 ? 9.018 : 12.005 : size === 18 ? 12.996 : 17.335, 0.035);
});
// Liberation Sans kern table: AV -152 and To -227 in 2048 units/em.
for (const [pair, advance, kern] of [["AV", 0.667, -152], ["To", 0.611, -227]] as const)
  it(`positions Arial ${pair} with pair kerning`, async () => {
    const {glyphs} = await convert(deck(run(pair)), "file");
    near(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4], (advance + kern / 2048) * 18);
  });
it("wraps using kerned widths and keeps colored underlines at painted endpoints", async () => {
  const display = await convert(deck(run("Ta", 'u="sng"', 24, "Arial", "FF0000") + run(" To", 'u="sng"', 24, "Arial", "0000FF"), 59), "command");
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Ta To");
  assert.equal(new Set(display.glyphs.map(g => g.baselineY)).size, 1);
  for (const path of display.paths) {
    const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
    const glyphs = display.glyphs.filter(g => g.matrix[4] >= points[0]!.x - 0.002 && g.matrix[4] < points[1]!.x - 0.002);
    near(points[0]!.x, glyphs[0]!.matrix[4]);
    near(points[1]!.x, glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth);
    assert.deepEqual(path.strokeColor, glyphs[0]!.color);
  }
  assert.ok(display.paths.length >= 2);
  const narrow = await convert(deck(run("Ta To", "", 24), 57), "command");
  assert.equal(new Set(narrow.glyphs.map(g => g.baselineY)).size, 2);
});
