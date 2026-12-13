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
it(`preserves RTF double strike through the ${mode} wrapper`, async () => {
  const source = prefix + String.raw`{\header\pard {\striked Header words}\par}{\footer\pard {\striked Footer words}\par}\pard {\striked Body words}\par}`;
  assert.deepEqual(await convert(source, mode), await convert(source, reference));
});

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2): Arial 24pt
// RTF strikes; Courier 12pt uses the recorded Writer double-strike metrics.
for (const mode of modes)
for (const [kind, family, size, offsets, width, scoped] of [
  ["body", 0, 24, [4.7, 7.1], 0.8, false], ["body", 2, 12, [1.8, 3.3], 0.5, true],
  ["header", 0, 24, [4.7, 7.1], 0.8, true], ["footer", 2, 12, [1.8, 3.3], 0.5, false]
] as const) it(`renders RTF ${kind} double strike, face ${family} ${size}pt, scoped=${scoped} (${mode})`, async () => {
  const source = (decorated: boolean) => {
    const double = decorated ? "\\striked" : "\\striked0", single = decorated ? "\\strike" : "\\strike0";
    const content = `\\f${family}\\fs${size * 2} ` + (scoped
      ? `A{${double} B{\\striked0 C{${double} D}E}F\\strike0 G${double} H{\\plain I}J{${single} K}L}M`
      : `Before {${double} Two Words} After`);
    return prefix + (kind === "body" ? `\\pard ${content}\\par` : `{\\${kind}\\pard ${content}\\par}\\pard Body\\par`) + "}";
  };
  const actual = await convert(source(true), mode), plain = await convert(source(false), mode);
  const layout = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, baseline: g.baselineY}));
  assert.deepEqual(layout(actual), layout(plain), "decoration leaves searchable text, fonts and baselines unchanged");
  assert.equal(plain.paths.length, 0);
  if (!scoped) {
    const single = await convert(source(true).replaceAll("\\striked", "\\strike"), mode);
    const positions = (display: typeof actual) => display.glyphs.map(g => ({
      ...g, matrix: g.matrix.map(value => Math.round(value * 1000) / 1000), advanceWidth: Math.round(g.advanceWidth * 1000) / 1000
    }));
    assert.deepEqual(positions(actual), positions(single), "double strike preserves single-strike text metrics");
    for (const path of single.paths) {
      assert.equal(path.strokeWidth, family === 0 ? 1.3 : 0.8);
      const point = path.segments[0]!;
      assert.ok(point.kind === "move");
      const target = single.glyphs.find(g => g.unicode === "T")!;
      assert.ok(Math.abs(point.y - target.baselineY - (family === 0 ? 6.3 : 2.8)) < 0.001);
    }
    assert.ok(single.paths.length > 0);
  }
  const glyphs = actual.glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
  assert.equal(glyphs.map(g => g.unicode).join(""), scoped ? "ABCDEFGHIJKLM" : "Before Two Words After");
  const counts = scoped ? [0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 1, 2, 0] : [..."Before Two Words After"].map((_, i) => i >= 7 && i < 16 ? 2 : 0);
  assert.ok(actual.paths.every(path => path.segments.length === 2 && path.segments[0]?.kind === "move" && path.segments[1]?.kind === "line" && path.segments[0].y === path.segments[1].y));
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lines = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
        && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
    });
    const count = counts[glyphs.indexOf(glyph)] ?? 0;
    assert.equal(lines.length, count, `stroke count for ${glyph.unicode}`);
    if (count === 2) {
      assert.deepEqual(lines.map(path => Math.round(((path.segments[0] as {y: number}).y - glyph.baselineY) * 1000) / 1000).sort((a, b) => a - b), offsets);
      for (const line of lines) {
        assert.equal(line.strokeWidth, width);
        assert.deepEqual(line.strokeColor, glyph.color);
      }
    }
  }
});
