import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, family: string, properties = "") => `<a:r><a:rPr sz="1800" ${properties}><a:latin typeface="${family}"/></a:rPr><a:t>${text}</a:t></a:r>`;
function deck(paragraphs: string) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="5080000" cy="3657600"/></a:xfrm></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0"/>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.pptx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.002, `${actual} should be ${expected}`);
}
for (const text of ["Ta", "HH"]) it(`preserves the supplied Courier New ${text} slide's WASM advances`, async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-kern-courier18-${text.toLowerCase()}.pptx`, import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontName, "LiberationMono");
    assert.equal(glyph.fontSize, 18);
    near(glyph.advanceWidth, 10.8);
  }
  near(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4], 10.8);
});
for (const family of ["Courier New", "Courier"]) for (const [properties, face] of [
  ["", "LiberationMono"], ['b="1"', "LiberationMono-Bold"], ['i="1"', "LiberationMono-Italic"], ['b="1" i="1"', "LiberationMono-BoldItalic"]
]) it(`preserves ${family} ${face} with an adjacent Arial control`, async () => {
  const glyphs = await convert(deck(`<a:p>${run("TaiW", family, properties)}${run("HH", "Arial")}</a:p>`));
  assert.equal(glyphs.map(g => g.unicode).join(""), "TaiWHH");
  for (const [index, glyph] of glyphs.slice(0, 4).entries()) {
    assert.equal(glyph.fontName, face);
    assert.equal(glyph.fontSize, 18);
    near(glyph.advanceWidth, 10.8);
    near(glyph.matrix[4], glyphs[0]!.matrix[4] + index * 10.8);
  }
  near(glyphs[4]!.matrix[4], glyphs[0]!.matrix[4] + 43.2);
  for (const glyph of glyphs.slice(4)) {
    assert.equal(glyph.fontName, "Helvetica");
    near(glyph.advanceWidth, 12.996);
  }
});
it("keeps columns aligned across Courier New paragraphs of different glyph widths", async () => {
  const lines = ["ii  12", "WW  34"];
  const glyphs = await convert(deck(lines.map(text => `<a:p>${run(text, "Courier New")}</a:p>`).join("")));
  assert.equal(glyphs.map(g => g.unicode).join(""), lines.join(""));
  assert.notEqual(glyphs[0]!.baselineY, glyphs[6]!.baselineY);
  for (let index = 0; index < 6; index++) {
    near(glyphs[index]!.matrix[4], glyphs[index + 6]!.matrix[4]);
    near(glyphs[index]!.matrix[4], glyphs[0]!.matrix[4] + index * 10.8);
  }
});
