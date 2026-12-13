import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const prefix = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}{\f2 Courier New;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24 `;
const modes = ["command", "sync"] as const;
async function convert(source: string, mode: typeof modes[number] | "file" | "async") {
  const input = new TextEncoder().encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (mode === "command" || mode === "file") {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    output = await readFuseFile(fs, "/output/input.pdf");
  } else {
    const files = new Map([["/input.rtf", input]]);
    const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const [mode, reference] of [["file", "command"], ["async", "sync"]] as const)
it(`preserves RTF underline through the ${mode} wrapper`, async () => {
  const source = prefix + String.raw`{\header\pard {\ul Header words}\par}{\footer\pard {\ul Footer words}\par}\pard {\ul Body words}\par}`;
  assert.deepEqual(await convert(source, mode), await convert(source, reference));
});

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2:
// baseline-relative stroke center and width in points, rounded to its 720dpi grid.
// Sample each font, size scaling, and both story placements without crossing them.
for (const mode of modes)
for (const [kind, family, size, offset, width] of [
  ["body", 0, 12, 1.3, 0.6], ["body", 0, 24, 2.6, 1.3],
  ["body", 1, 12, 1.4, 0.7], ["body", 2, 24, 3.7, 1.7],
  ["header", 0, 24, 2.6, 1.3], ["footer", 1, 12, 1.4, 0.7]
] as const) {
  it(`matches RTF ${kind} single underline metrics, face ${family} ${size}pt (${mode})`, async () => {
    const source = (underline: boolean) => {
      const content = `${kind === "footer" ? "" : String.raw` \f${family}`}\\fs${size * 2} Before {\\ul${underline ? "" : "0"} Target} After\\par`;
      return prefix + (kind === "body" ? `\\pard${content}` : `{\\${kind}\\pard${content}}\\pard Body\\par`) + "}";
    };
    const actual = await convert(source(true), mode), plain = await convert(source(false), mode);
    const layout = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, baseline: g.baselineY}));
    assert.deepEqual(layout(actual), layout(plain), "decoration preserves fonts, colors and paragraph placement");
    assert.equal(plain.paths.length, 0);
    const glyphs = actual.glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before Target After");
    assert.equal(actual.glyphs.filter(g => !glyphs.includes(g)).map(g => g.unicode).join(""), kind === "body" ? "" : "Body");
    assert.equal(actual.paths.length, 1);
    const path = actual.paths[0]!, [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    const covered = glyphs.filter(g => {
      const x = g.matrix[4] + g.advanceWidth / 2;
      return x > start.x && x < end.x;
    });
    assert.equal(covered.map(g => g.unicode).join(""), "Target");
    assert.ok(Math.abs(covered[0]!.baselineY - start.y - offset) < 0.001, `offset ${covered[0]!.baselineY - start.y}, expected ${offset}`);
    assert.equal(path.strokeWidth, width);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  });
}

for (const mode of modes)
for (const [kind, family, size, offset, width] of [
  ["body", 0, 24, 2.6, 1.3], ["header", 2, 24, 3.7, 1.7], ["footer", 1, 24, 2.7, 1.3]
] as const)
it(`preserves RTF ${kind} underline metrics through bold, italic, color and local plain reset, face ${family} (${mode})`, async () => {
  const source = (underline: boolean) => {
    const content = String.raw`\f${family}\fs${size * 2} Before {\ul${underline ? "" : "0"}\cf1 A{\b B}{\i C}{\b\i D}{\plain Reset}E} After\par`;
    return prefix + String.raw`{\colortbl;\red255\green0\blue0;}`
      + (kind === "body" ? `\\pard ${content}` : `{\\${kind}\\pard ${content}}\\pard Body\\par`) + "}";
  };
  const actual = await convert(source(true), mode), plain = await convert(source(false), mode);
  const layout = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, baseline: g.baselineY}));
  assert.deepEqual(layout(actual), layout(plain));
  assert.equal(plain.paths.length, 0);
  const glyphs = actual.glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before ABCDResetE After");
  assert.equal(actual.glyphs.filter(g => !glyphs.includes(g)).map(g => g.unicode).join(""), kind === "body" ? "" : "Body");
  assert.equal(actual.paths.length, 5);
  assert.equal(new Set(glyphs.filter(g => g.color.r === 1).map(g => g.fontName)).size, 4);
  assert.ok(glyphs.slice(11, 16).every(g => g.fontSize === 12 && g.color.r === 0), "plain resets size and color locally");
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lines = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle
        && Math.abs(glyph.baselineY - start.y - offset) < 0.001;
    });
    const marked = glyph.color.r === 1;
    assert.equal(lines.length, Number(marked), glyph.unicode);
    if (marked) {
      assert.equal(lines[0]!.strokeWidth, width);
      assert.deepEqual(lines[0]!.strokeColor, glyph.color);
    }
  }
});
