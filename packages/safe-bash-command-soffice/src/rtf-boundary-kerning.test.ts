import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";
import { DocxStoryLines, renderDocxStory } from "./docx-stories.js";

async function convert(source: string, route: "command" | "sync" = "command") {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(source);
  try {
    if (route === "sync") {
      const files = new Map([["/input.rtf", input]]);
      const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.rtf"), input);
      return PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    }
    await writeFuseFile(fs, "/input.rtf", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2), relative origins at 18pt.
const fixtures: {name: string; input: string; origins: number[]}[] = JSON.parse(readFileSync(new URL("./fixtures/rtf-boundary-kerning.json", import.meta.url), "utf8"));
for (const fixture of fixtures) it(`preserves contextual advances: ${fixture.name}`, async () => {
  const glyphs = (await convert(fixture.input)).filter(g => g.fontSize === 18);
  assert.equal(glyphs.map(g => g.unicode).join(""), "H A");
  for (const [i, glyph] of glyphs.entries()) {
    const actual = glyph.matrix[4] - glyphs[0]!.matrix[4];
    assert.ok(Math.abs(actual - fixture.origins[i]!) < 0.04, `glyph ${i}: ${actual} vs ${fixture.origins[i]}`);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, Number(i === 2 && fixture.name.endsWith("-color"))]);
  }
});

function document(content: string, story: string, width = 468) {
  const paragraph = String.raw`\pard\f0\fs36 ${content}\par`;
  return String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}}{\colortbl;\red0\green0\blue255;}\paperw${(width + 144) * 20}\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720 ${story === "body" ? paragraph : `{\\${story} ${paragraph}}\\pard\\fs24 Body\\par`}}`;
}

for (const story of ["body", "header", "footer"]) {
  for (const alignment of ["ql", "qc", "qr"]) for (const route of ["command", "sync"] as const) if (story === "body" || route === "command")
  it(`${story} preserves alignment and kerning across color scopes (${route})`, async () => {
    const plain = await convert(document(`\\${alignment} H A`, story), route);
    const colored = await convert(document(`\\${alignment} H {\\cf1 A}`, story), route);
    assert.equal(plain.length, colored.length);
    // Recorded WASM 24.8.8 body PDF: plain uses TJ=54 before A (17.01pt);
    // the color portion starts at 17pt. Stories retain their physical cursor.
    const boundaryAdvance = story === "body" ? -0.01 : (1 - (722 + 277) / 1000) * 18;
    if (story === "body") {
      assert.ok(Math.abs(plain[2]!.matrix[4] - plain[0]!.matrix[4] - 17.01) < 0.000001);
      assert.ok(Math.abs(colored[2]!.matrix[4] - colored[0]!.matrix[4] - 17) < 0.000001);
    }
    plain.forEach((g, i) => assert.ok(Math.abs(g.matrix[4] + (i === 2 ? boundaryAdvance : 0) - colored[i]!.matrix[4]) < 0.01));
  });
  for (const [name, content, width] of [
    ["explicit break", String.raw`T\line {\cf1 a}`, 468],
    ["forced wrap", String.raw`T{\cf1 a}`, 18],
    ["word wrap", String.raw`H {\cf1 A}`, 24]
  ] as const) it(`${story} clears context at ${name}`, async () => {
    const glyphs = (await convert(document(content, story, width))).filter(g => g.fontSize === 18 && g.unicode !== " ");
    assert.equal(glyphs.length, 2);
    assert.notEqual(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
    for (const g of glyphs) assert.ok(Math.abs(g.matrix[4] - (story === "body" ? 72.1 : 72)) < 0.01);
  });
  it(`${story} uses boundary kerning when deciding whether text fits`, async () => {
    const glyphs = (await convert(document(String.raw`T{\cf1 a}`, story, 19.5))).filter(g => g.fontSize === 18);
    assert.equal(glyphs.length, 2);
    assert.equal(glyphs[0]!.baselineY, glyphs[1]!.baselineY);
    assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - 9) < 0.04);
  });
  for (const control of [String.raw`\f1`, String.raw`\fs48`, String.raw`\b`, String.raw`\i`]) it(`${story} retains preceding metrics (${control})`, async () => {
    const glyphs = (await convert(document(`T{${control}\\cf1 a}`, story))).filter(g => g.unicode === "T" || g.unicode === "a");
    assert.equal(glyphs.length, 2);
    assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - 9) < 0.04);
  });
}

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2), preceding run at 12pt.
const fontFixtures: {name: string; input: string; origins: number[]; sizes: number[]}[] = JSON.parse(readFileSync(new URL("./fixtures/rtf-font-boundary-kerning.json", import.meta.url), "utf8"));
for (const fixture of fontFixtures) it(`retains preceding font advances: ${fixture.name}`, async () => {
  const glyphs = (await convert(fixture.input)).filter(g => "H A".includes(g.unicode));
  assert.equal(glyphs.map(g => g.unicode).join(""), "H A");
  glyphs.forEach((glyph, i) => {
    const actual = glyph.matrix[4] - glyphs[0]!.matrix[4];
    assert.ok(Math.abs(actual - fixture.origins[i]!) < 0.04, `glyph ${i}: ${actual} vs ${fixture.origins[i]}`);
    assert.equal(glyph.fontSize, fixture.sizes[i]);
  });
});


for (const story of ["body", "header", "footer"]) {
  for (const alignment of ["ql", "qc", "qr"]) it(`${story} aligns mixed-size painted advances (${alignment})`, async () => {
    const glyphs = (await convert(document(`\\${alignment}\\fs24 H {\\fs48\\cf1 A}`, story))).filter(g => "H A".includes(g.unicode));
    const left = glyphs[0]!.matrix[4], right = glyphs[2]!.matrix[4] + 16.008;
    assert.ok(Math.abs(glyphs[2]!.matrix[4] - left - 11.35) < 0.04);
    // Body right alignment includes Writer's one-twip boundary adjustment.
    assert.ok(Math.abs(alignment === "qr" ? right - 540 : alignment === "qc" ? (left + right) / 2 - 306 : left - (story === "body" ? 72.1 : 72)) < (story === "body" && alignment === "qr" ? 0.08 : 0.04));
    assert.deepEqual(glyphs.map(g => [g.fontName, g.fontSize, g.color.b]), [["LiberationSans", 12, 0], ["LiberationSans", 12, 0], ["LiberationSans", 24, 1]]);
  });
  // Exact body origins recorded from WASM 24.8.8 PDF Td/TJ operands.
  for (const [control, plainOrigin, mixedOrigin] of [[String.raw`\b`, 9.666, 9.65], [String.raw`\i`, 9.342, 9.35],
    [String.raw`\b\i`, 10.332, 10.35], [String.raw`\f1`, 9.738, 9.75]] as const)
  for (const route of ["command", "sync"] as const) if (story === "body" || route === "command")
  it(`${story} takes the pair from the left font (${control}, ${route})`, async () => {
    const plain = (await convert(document(`${control} Ta`, story), route)).filter(g => g.unicode === "T" || g.unicode === "a");
    const mixed = (await convert(document(`${control} T{\\b0\\i0\\f0\\fs48\\cf1 a}`, story), route)).filter(g => g.unicode === "T" || g.unicode === "a");
    assert.equal(mixed.length, 2);
    // Stories retain T's physical hmtx residual. Body portions complete their
    // preceding pair in twips and paint through the recorded integer PDF widths.
    const boundaryAdvance = story === "body" ? mixedOrigin - plainOrigin : (1251 / 2048 - 610 / 1000) * 18;
    if (story === "body") {
      assert.ok(Math.abs(plain[1]!.matrix[4] - plain[0]!.matrix[4] - plainOrigin) < 0.000001);
      assert.ok(Math.abs(mixed[1]!.matrix[4] - mixed[0]!.matrix[4] - mixedOrigin) < 0.000001);
    }
    assert.ok(Math.abs((mixed[1]!.matrix[4] - mixed[0]!.matrix[4]) - (plain[1]!.matrix[4] - plain[0]!.matrix[4]) - boundaryAdvance) < 0.01);
    assert.equal(mixed[0]!.fontName, plain[0]!.fontName);
    assert.deepEqual([mixed[1]!.fontName, mixed[1]!.fontSize, mixed[1]!.color.b], ["LiberationSans", 24, 1]);
  });
  for (const [left, right, advance] of [["", String.raw`\kerning0`, 6], [String.raw`\kerning0`, "", 7.32]] as const)
    it(`${story} uses the left kerning switch across size changes (${left}, ${right})`, async () => {
      const glyphs = (await convert(document(`\\fs24 {${left} T}{\\fs48${right} a}`, story))).filter(g => g.unicode === "T" || g.unicode === "a");
      assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - advance) < 0.04);
    });
  for (const [content, width, sameLine] of [
    [String.raw`\fs24 T{\fs48 a}`, 20, true],
    [String.raw`\fs24 T{\fs48 a}`, 19, false],
    [String.raw`\fs24 T\line {\fs48 a}`, 468, false],
    [String.raw`\fs24 H {\fs48 A}`, 25, false]
  ] as const) it(`${story} resets mixed-font context at real breaks (${content}, ${width})`, async () => {
    const glyphs = (await convert(document(content, story, width))).filter(g => "TaHA".includes(g.unicode));
    assert.equal(glyphs.length, 2);
    assert.equal(glyphs[0]!.baselineY === glyphs[1]!.baselineY, sameLine);
    assert.ok(Math.abs(glyphs[1]!.matrix[4] - (story === "body" ? 72.1 : 72) - (sameLine ? 6 : 0)) < 0.04);
  });
}

for (const boundary of ["image", "tab"]) it(`story ${boundary} ends font context`, () => {
  const lines = new DocxStoryLines<string>(468, 792);
  lines.add("T", {size: 12, fontFamily: "Arial", autoKerning: true});
  if (boundary === "image") lines.addImage("image", 10, 10);
  else lines.add("\t");
  lines.add("a", {size: 24, fontFamily: "Times-Roman", autoKerning: true});
  lines.endLine();
  assert.ok(Math.abs(lines.lines[0]!.runs.at(-1)!.x - (boundary === "image" ? 17.32 : 36)) < 0.04);
});

it("story fields neither receive nor supply a pair across font changes", () => {
  const style = {size: 12, fontFamily: "Arial" as const, autoKerning: true};
  const lines = renderDocxStory([
    {text: "A", ...style}, {field: "PAGE", numberFormat: "ROMAN", ...style, size: 24},
    {text: "A\n", ...style}
  ], 468, 792, 5, 5);
  assert.deepEqual(lines[0]!.runs.map(run => "text" in run ? run.text : ""), ["A", "V", "A"]);
  assert.ok(Math.abs(lines[0]!.runs[1]!.x - 8.004) < 0.04);
  assert.ok(Math.abs(lines[0]!.runs[2]!.x - 24.012) < 0.04);
});


for (const story of ["body", "header", "footer"]) it(`${story} preserves field boundaries in PDF painting`, async () => {
  const content = String.raw`\fs24 T{\field{\*\fldinst PAGE}{\fldrslt {\fs48 99}}}a`;
  const glyphs = (await convert(document(content, story))).filter(g => "T1a".includes(g.unicode));
  assert.equal(glyphs.map(g => g.unicode).join(""), "T1a");
  assert.deepEqual(glyphs.map(g => g.fontSize), [12, 24, 12]);
  assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - 7.32) < 0.04);
  assert.ok(Math.abs(glyphs[2]!.matrix[4] - glyphs[0]!.matrix[4] - 20.664) < 0.04);
});
