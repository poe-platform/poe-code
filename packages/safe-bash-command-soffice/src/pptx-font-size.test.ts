import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, size?: number) => `<a:r>${size === undefined ? "" : `<a:rPr sz="${size * 100}"/>`}<a:t>${text}</a:t></a:r>`;
function deck(paragraphs: string, width = 400, body = '<a:bodyPr lIns="0" tIns="0" rIns="0"/>', positioned = true) {
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp>'
      + (positioned ? `<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="${width * 12700}" cy="3657600"/></a:xfrm></p:spPr>` : "")
      + `<p:txBody>${body}${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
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
function label(glyphs: readonly PdfPlacedGlyph[], text: string) {
  const offset = glyphs.map(glyph => glyph.unicode).join("").indexOf(text);
  assert.ok(offset >= 0, `missing ${text}`);
  return glyphs.slice(offset, offset + text.length);
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} should be ${expected}`);
}

for (const route of ["command", "file"] as const) for (const size of [36, 18])
  it(`preserves the attached slide's ${size}pt control (${route})`, async () => {
    const original = new Uint8Array(await readFile(new URL("./fixtures/presentation-font-size.pptx", import.meta.url)));
    const entries = readZipArchiveEntries(original);
    if (size === 18) entries.set("ppt/slides/slide1.xml", encode(new TextDecoder().decode(entries.get("ppt/slides/slide1.xml")).replace('sz="3600"', 'sz="1800"')));
    const glyphs = label(await convert(size === 36 ? original : createStoredZipArchive(Object.fromEntries(entries)), route), "Slide marker");
    assert.ok(glyphs.every(glyph => glyph.fontSize === size));
  });

for (const positioned of [true, false]) it(`preserves mixed sizes and a shared baseline (${positioned ? "positioned" : "fallback"})`, async () => {
  const glyphs = await convert(deck(`<a:p>${run("Large", 36)}${run("small", 18)}${run("fraction", 12.5)}</a:p>`, 400, undefined, positioned));
  for (const [text, size] of [["Large", 36], ["small", 18], ["fraction", 12.5]] as const) {
    const selected = label(glyphs, text);
    assert.ok(selected.every(glyph => glyph.fontSize === size), `${text} must use ${size}pt`);
    near(selected[0]!.baselineY, glyphs[0]!.baselineY);
  }
  const large = label(glyphs, "Large"), small = label(glyphs, "small");
  near(small[0]!.matrix[4], large.at(-1)!.matrix[4] + large.at(-1)!.advanceWidth);
});

it("applies paragraph default sizes without leaking a neighboring run or paragraph size", async () => {
  const glyphs = await convert(deck(`<a:p><a:pPr><a:defRPr sz="2400"/></a:pPr>${run("Default")}${run("Big", 36)}${run("Again")}</a:p><a:p>${run("Next", 18)}</a:p>`));
  for (const [text, size] of [["Default", 24], ["Big", 36], ["Again", 24], ["Next", 18]] as const)
    assert.ok(label(glyphs, text).every(glyph => glyph.fontSize === size), `${text} must use ${size}pt`);
  assert.ok(label(glyphs, "Next")[0]!.baselineY < glyphs[0]!.baselineY - 36);
});

it("wraps using glyph advances across mixed-size run boundaries", async () => {
  const glyphs = await convert(deck(`<a:p>${run("WW", 36)}${run("ii", 18)}${run(" next", 18)}</a:p>`, 80));
  const wide = label(glyphs, "WW"), narrow = label(glyphs, "ii"), next = label(glyphs, "next");
  near(wide[0]!.baselineY, narrow[0]!.baselineY);
  assert.ok(next[0]!.baselineY < wide[0]!.baselineY - 36);
  near(next[0]!.matrix[4], wide[0]!.matrix[4]);
  const thin = await convert(deck(`<a:p>${run("iiii iiii", 18)}</a:p>`, 50));
  assert.ok(thin.every(glyph => glyph.baselineY === thin[0]!.baselineY), "narrow glyphs fit on one line");
});

it("keeps explicit line breaks and sizes on either side", async () => {
  const glyphs = await convert(deck(`<a:p>${run("Before", 36)}<a:br/>${run("After", 18)}</a:p>`));
  assert.ok(label(glyphs, "After")[0]!.baselineY < label(glyphs, "Before")[0]!.baselineY - 36);
  near(label(glyphs, "After")[0]!.matrix[4], label(glyphs, "Before")[0]!.matrix[4]);
});

it("centers no-wrap auto-fit using each run's measured width", async () => {
  const glyphs = await convert(deck(`<a:p>${run("Wide", 36)}${run("narrow", 18)}</a:p>`, 240,
    '<a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0"><a:spAutoFit/></a:bodyPr>'));
  const width = measureStandard14TextWidth("Wide", "Helvetica", 36) + measureStandard14TextWidth("narrow", "Helvetica", 18);
  near(glyphs[0]!.matrix[4], 72 + 120 - width / 2);
  near(glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth, 72 + 120 + width / 2);
});

it("reserves room for a larger font on the following line or paragraph", async () => {
  for (const separator of ["<a:br/>", "</a:p><a:p>"]) {
    const glyphs = await convert(deck(`<a:p>${run("Small", 12)}${separator}${run("Large", 48)}</a:p>`));
    const small = label(glyphs, "Small"), large = label(glyphs, "Large");
    assert.ok(Math.max(...large.map(glyph => glyph.bbox[3])) < Math.min(...small.map(glyph => glyph.bbox[1])), "larger following text must not overlap the previous line");
  }
});

it("preserves run colors independently of mixed sizes and explicit breaks", async () => {
  const fill = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
  const glyphs = await convert(deck(`<a:p><a:pPr><a:defRPr sz="1800">${fill("0000FF")}</a:defRPr></a:pPr><a:r><a:rPr sz="3600">${fill("FF0000")}</a:rPr><a:t>Red</a:t></a:r><a:br/>${run("Blue")}</a:p>`));
  for (const glyph of label(glyphs, "Red")) {
    assert.equal(glyph.fontSize, 36); assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
  }
  for (const glyph of label(glyphs, "Blue")) {
    assert.equal(glyph.fontSize, 18); assert.deepEqual(glyph.color, {r: 0, g: 0, b: 1});
  }
  assert.ok(label(glyphs, "Blue")[0]!.baselineY < glyphs[0]!.baselineY);
});


it("preserves the reference subscript's relative size and displacement", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/presentation-subscript.pptx", import.meta.url)));
  const glyphs = await convert(input);
  const before = label(glyphs, "Before"), target = label(glyphs, "Target"), after = label(glyphs, "After");
  assert.ok(Math.abs(target[0]!.fontSize - 10.403) < 0.06);
  assert.ok(Math.abs(before[0]!.baselineY - target[0]!.baselineY - 4.507) < 0.02);
  near(before[0]!.baselineY, after[0]!.baselineY);
  assert.equal(after[0]!.fontSize, 18);
});

for (const size of [18, 30]) it(`lays out ${size}pt subscripts with normal resets and reduced advances`, async () => {
  const sub = `<a:r><a:rPr baseline="-25000"/><a:t>WW</a:t></a:r>`;
  const reset = `<a:r><a:rPr baseline="0"/><a:t>ii</a:t></a:r>`;
  const paragraphs = `<a:p><a:pPr><a:defRPr sz="${size * 100}"/></a:pPr>${run("ii")}${sub}${reset}${run(" next")}</a:p>`;
  const width = measureStandard14TextWidth("iiii next", "Helvetica", size) + measureStandard14TextWidth("WW", "Helvetica", size * 0.58) + 1;
  const glyphs = await convert(deck(paragraphs, Math.ceil(width)));
  const target = label(glyphs, "WW"), next = label(glyphs, "next");
  near(target[0]!.fontSize, size * 0.58);
  near(target[0]!.baselineY, glyphs[0]!.baselineY - size * 0.25);
  near(next[0]!.baselineY, glyphs[0]!.baselineY);
  near(glyphs[4]!.baselineY, glyphs[0]!.baselineY);
  assert.equal(glyphs[4]!.fontSize, size);
  near(glyphs[4]!.matrix[4], target.at(-1)!.matrix[4] + target.at(-1)!.advanceWidth);
});
