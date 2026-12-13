import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0 RTF PDFs, converter 2.7.2.
// Stroke centers are relative to the glyph baseline; widths are in points.
const prefix = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}{\f2 Courier New;}}{\colortbl;\red255\green0\blue0;}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24 `;

for (const mode of ["command", "sync"] as const) {
  async function convert(contents: string) {
    const input = new TextEncoder().encode(prefix + contents + "}");
    const original = input.slice();
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.rtf"), original);
      output = files.get("/output/input.pdf")!;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  }

  const glyphLayout = (glyphs: Awaited<ReturnType<typeof convert>>["glyphs"]) => glyphs.map(g => ({
    text: g.unicode, font: g.fontName, size: g.fontSize, baseline: g.baselineY, color: g.color
  }));

  // Font metrics, scaling and story origins are independent of one another.
  for (const [kind, font, family, size, offset, width] of [
    ["body", 0, "Arial", 12, 3.1, 0.6], ["body", 0, "Arial", 24, 6.3, 1.3],
    ["body", 1, "Times New Roman", 12, 3.1, 0.7], ["body", 2, "Courier New", 24, 5.6, 1.7],
    ["header", 0, "Arial", 24, 6.3, 1.3], ["footer", 1, "Times New Roman", 12, 3.1, 0.7]
  ] as const) {
    it(`matches RTF ${kind} strike metrics for ${family} ${size}pt (${mode})`, async () => {
      const contents = (strike: string) => {
        const text = String.raw`\pard ${kind === "footer" ? "" : `\\f${font}`}\fs${size * 2} Before {${strike}Target} After\par`;
        return kind === "body" ? text : `{\\${kind}${text}}\\pard Body\\par`;
      };
      const page = await convert(contents(String.raw`\strike `)), control = await convert(contents(""));
      assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs), "strike preserves glyphs, font and baselines");
      assert.equal(control.paths.length, 0);
      const glyphs = page.glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
      assert.equal(glyphs.map(g => g.unicode).join(""), "Before Target After");
      const targets = glyphs.slice(7, 13);
      assert.ok(targets.every(g => g.fontSize === size));
      assert.equal(page.paths.length, 1);
      const path = page.paths[0]!;
      assert.ok(Math.abs(path.strokeWidth - width) < 0.001, `width ${path.strokeWidth}, expected ${width}`);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.equal(path.segments.length, 2);
      for (const point of path.segments) {
        assert.ok(point.kind === "move" || point.kind === "line");
        assert.ok(Math.abs(point.y - targets[0]!.baselineY - offset) < 0.001,
          `offset ${point.y - targets[0]!.baselineY}, expected ${offset}`);
      }
    });
  }

  for (const [kind, font, family, size, offset, width] of [
    ["header", 2, "Courier New", 24, 5.6, 1.7], ["footer", 1, "Times New Roman", 24, 6.2, 1.3]
  ] as const)
  it(`preserves scoped strike faces, resets and color in RTF ${kind}, ${family} ${size}pt (${mode})`, async () => {
    const contents = (strike: string) => String.raw`{${"\\" + kind}\pard\f${font}\fs${size * 2} {${strike}\cf1 A{\b B}{\i I}{\b\i C}\b\i D\b0\i0 E\strike0 N${strike}\plain P}Z\par}\pard Body\par`;
    const page = await convert(contents(String.raw`\strike `)), control = await convert(contents(""));
    assert.deepEqual(glyphLayout(page.glyphs), glyphLayout(control.glyphs), "strike preserves glyphs, faces, color and baselines");
    assert.equal(control.paths.length, 0);
    const story = page.glyphs.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 72);
    assert.equal(story.map(g => g.unicode).join(""), "ABICDENPZ");
    assert.equal(new Set(story.slice(0, 6).map(g => g.fontName)).size, 4);
    assert.equal(story[0]!.fontName, story[5]!.fontName, "b0 and i0 restore the regular face");
    assert.equal(story[7]!.fontSize, 12, "plain restores the default size");
    assert.deepEqual(story[7]!.color, {r: 0, g: 0, b: 0});
    for (const glyph of page.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
          && start.y === end.y && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
      });
      const struck = story.indexOf(glyph) >= 0 && story.indexOf(glyph) < 6;
      assert.equal(paths.length, Number(struck), glyph.unicode);
      if (!struck) continue;
      assert.equal(glyph.fontSize, size);
      assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
      const path = paths[0]!, point = path.segments[0]!;
      assert.ok(point.kind === "move");
      assert.ok(Math.abs(point.y - glyph.baselineY - offset) < 0.001);
      assert.ok(Math.abs(path.strokeWidth - width) < 0.001);
      assert.deepEqual(path.strokeColor, glyph.color);
    }
  });
}
