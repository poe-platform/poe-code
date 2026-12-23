import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["sync", "async", "command"] as const) {
  for (const [name, source, runs] of [
    ["scoped strike", String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 Plain {\strike Struck} plain\par}`, [["Plain ", false], ["Struck", true], [" plain", false]]],
    ["nested groups and strike0", String.raw`{\rtf1\strike A{\strike0 B{\strike C}D}E\strike0 F\strike1 G\strike0 H}`, [["A", true], ["B", false], ["C", true], ["D", false], ["E", true], ["F", false], ["G", true], ["H", false]]],
    ["mixed styles and plain reset", String.raw`{\rtf1{\colortbl;\red255;}A{\strike B{\b\i\fs30\cf1 C}{\plain D}E}F}`, [["A", false], ["B", true], ["C", true], ["D", false], ["E", true], ["F", false]]],
    ["escaped text and hidden state", String.raw`{\rtf1{\*\unknown\strike Hidden}A{\strike \'e9\{\}\\}B}`, [["A", false], ["é{}\\", true], ["B", false]]]
  ] as const) it(`preserves RTF ${name} (${mode})`, async () => {
    const input = new TextEncoder().encode(source), original = input.slice();
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", input);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/output/input.pdf");
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    } else {
      const files = new Map([["/input.rtf", input]]);
      const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.rtf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/input.pdf")!;
      assert.deepEqual(files.get("/input.rtf"), original);
    }
    const {glyphs, paths} = PdfDocument.load(output).getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), runs.map(([text]) => text).join(""));
    const marked = runs.flatMap(([text, strike]) => [...text].map(() => strike));
    const strokes = paths.filter(path => path.strokeColor);
    assert.equal(strokes.length, runs.filter(([, strike]) => strike).length);
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.equal(stroke.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      const covered = glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > start.x && g.matrix[4] + g.advanceWidth / 2 < end.x);
      assert.ok(covered.length > 0);
      const first = covered[0]!, last = covered.at(-1)!;
      assert.ok(Math.abs(start.x - first.matrix[4]) < 0.001);
      assert.ok(Math.abs(end.x - last.matrix[4] - last.advanceWidth) < 0.001);
      assert.ok(Math.abs(start.y - (first.baselineY + (first.fontSize === 15 ? 3.9 : 3.1))) < 0.001);
      assert.deepEqual(stroke.strokeColor, first.color);
      assert.ok(covered.every(g => marked[glyphs.indexOf(g)]));
    }
    for (const [index, glyph] of glyphs.entries()) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      assert.equal(strokes.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && x > start.x && x < end.x;
      }).length, marked[index] ? 1 : 0);
    }
    if (name === "mixed styles and plain reset") {
      assert.equal(glyphs[2]!.fontName, "LiberationSerif-BoldItalic");
      assert.equal(glyphs[2]!.fontSize, 15);
      assert.deepEqual(glyphs[2]!.color, {r: 1, g: 0, b: 0});
      assert.equal(glyphs[3]!.fontName, "LiberationSerif");
      assert.equal(glyphs[3]!.fontSize, 12);
    }
  });
}
