import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const marker = "Font metrics marker";
// Independent fontkit/hmtx inspection of the original Carlito TTFs: advances and pair adjustments, 2048 units/em.
const faces = [
  ["", "Regular", [941,1080,1076,686,463,1636,1019,686,714,470,866,801,463,1636,981,714,931,1019,714], [-28,0,-19,0,0,0,-11,0,0,0,0,0,0,0,0,0,-66,0,0]],
  ['b="1"', "Bold", [940,1101,1099,710,463,1666,1031,710,728,503,857,817,463,1666,1011,728,983,1031,728], [-25,0,-19,0,0,0,-14,0,0,0,0,0,0,0,0,0,-56,0,0]],
  ['i="true"', "Italic", [941,1051,1053,686,463,1620,978,686,702,470,852,797,463,1620,1053,702,931,978,702], [-31,0,-20,0,0,0,-11,0,0,0,0,0,0,0,0,0,-68,0,0]],
  ['b="true" i="1"', "BoldItalic", [940,1080,1080,710,463,1646,1006,710,721,503,843,807,463,1646,1081,721,983,1006,721], [-31,0,-18,0,0,0,-14,0,0,0,0,0,0,0,0,0,-57,0,0]]
] as const;
const run = (text = marker, family = "Calibri", properties = "") => `<a:r><a:rPr sz="2400" ${properties}><a:latin typeface="${family}"/></a:rPr><a:t>${text}</a:t></a:r>`;
function deck(paragraph: string, width = 240, rotation = 0, wrap = false) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm rot="${rotation * 60000}"><a:off x="1270000" y="2032000"/><a:ext cx="${width * 12700}" cy="1016000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" wrap="${wrap ? "square" : "none"}"><a:spAutoFit/></a:bodyPr><a:p>${paragraph}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number, tolerance = 0.002) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
for (const route of ["command", "file"] as const) for (const [family, width, x] of [["calibri", 196.42, 153.638], ["arial", 213.34, 145.332]] as const)
  it(`matches the supplied ${family} slide's WASM width and auto-fit position (${route})`, async () => {
    const glyphs = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-font-${family}.pptx`, import.meta.url))), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), marker);
    assert.ok(glyphs.every(g => family === "calibri" ? g.fontName?.endsWith("Carlito-Regular") : g.fontName === "Helvetica"));
    near(glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth - glyphs[0]!.matrix[4], width, 0.3);
    near(glyphs[0]!.matrix[4], x, 0.3);
  });
for (const [properties, style, advances, kerning] of faces) it(`measures and draws Calibri ${style} using Carlito advances`, async () => {
  const glyphs = await convert(deck(run(marker, "Calibri", properties) + run("END", "Arial")));
  assert.equal(glyphs.map(g => g.unicode).join(""), marker + "END");
  let x = glyphs[0]!.matrix[4];
  for (const [index, advance] of advances.entries()) {
    const glyph = glyphs[index]!;
    assert.ok(glyph.fontName?.endsWith(`Carlito-${style}`), glyph.fontName);
    near(glyph.matrix[4], x);
    // PDF font widths are represented in integer thousandths of an em.
    near(glyph.advanceWidth, Math.round(advance * 1000 / 2048) * 24 / 1000);
    x += Math.round(advance * 1000 / 2048) * 24 / 1000 + kerning[index]! * 24 / 2048;
  }
  near(glyphs[marker.length]!.matrix[4], x);
  assert.equal(glyphs[marker.length]!.fontName, "Helvetica");
});
it("inherits paragraph fonts and emphasis, with direct false resets and no leaking between runs", async () => {
  const glyphs = await convert(deck('<a:pPr><a:defRPr sz="2400" b="1" i="1"><a:latin typeface="Calibri"/></a:defRPr></a:pPr>'
    + '<a:r><a:t>A</a:t></a:r>' + run("B", "Calibri", 'b="0" i="false"') + '<a:r><a:t>C</a:t></a:r>' + run("D", "Arial", 'b="0" i="0"')));
  assert.deepEqual(glyphs.map(g => g.fontName?.split("+").at(-1)), ["Carlito-BoldItalic", "Carlito-Regular", "Carlito-BoldItalic", "Helvetica"]);
});
it("wraps at the Calibri width while the Arial control still wraps earlier", async () => {
  const calibri = await convert(deck(run(), 205, 0, true)), arial = await convert(deck(run(marker, "Arial"), 205, 0, true));
  assert.equal(new Set(calibri.map(g => g.baselineY)).size, 1);
  assert.equal(new Set(arial.map(g => g.baselineY)).size, 2);
  const narrow = await convert(deck(run(), 130, 0, true));
  assert.deepEqual([...new Set(narrow.map(g => g.baselineY))].map(y => narrow.filter(g => g.baselineY === y).map(g => g.unicode).join("")), ["Font metrics", "marker"]);
});
it("centers Calibri using its real width before rotating the box", async () => {
  const plain = await convert(deck(run())), rotated = await convert(deck(run(), 240, 90));
  const width = faces[0][2].reduce((sum, advance, index) => sum + Math.round(advance * 1000 / 2048) * 24 / 1000 + faces[0][3][index]! * 24 / 2048, 0);
  near(plain[0]!.matrix[4], 220 - width / 2);
  for (let i = 0; i < plain.length; i++) {
    near(rotated[i]!.matrix[4], 220 + plain[i]!.matrix[5] - 340);
    near(rotated[i]!.matrix[5], 340 - plain[i]!.matrix[4] + 220);
    near(rotated[i]!.matrix[0], 0); near(rotated[i]!.matrix[1], -1);
  }
});
for (const failure of ["budget", "cancel"] as const) it(`keeps Calibri source and existing PDF intact on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = deck(run()), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel Calibri slide"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
