import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice 24.8 WASM: reduced size, Arial drop, and default Times New Roman drop.
const metrics = [[8, 4.6, 0.7, 0.7], [10, 5.8, 0.9, 0.9], [12, 7, 1, 1.1], [14, 8.1, 1.3, 1.2], [18, 10.4, 1.6, 1.7], [24, 13.9, 2.2, 2.2]] as const;

for (const mode of ["sync", "async", "command"] as const) {
  for (const [points, subSize, drop, serifDrop] of metrics) for (const [name, template, runs] of [
    ["water", String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\margl1440\margr1440\margt1440\margb1440\f0\fs24 Water: H{\sub 2}O\par}`, [["Water: H", false], ["2", true], ["O", false]]],
    ["nested reset", String.raw`{\rtf1 A{\sub B{\nosupersub C}D}E\sub F\nosupersub G}`, [["A", false], ["B", true], ["C", false], ["D", true], ["E", false], ["F", true], ["G", false]]],
    ["font color and plain", String.raw`{\rtf1{\fonttbl{\f0 Courier New;}}{\colortbl;\red255;}\f0\b\i\cf1 A{\sub B{\plain C}D}E}`, [["A", false], ["B", true], ["C", false], ["D", true], ["E", false]]]
  ] as const) {
    it(`preserves RTF subscript ${name} (${mode}, ${points}pt)`, async () => {
      const source = template.replaceAll("\\fs24", `\\fs${points * 2}`).replaceAll("\\rtf1", `\\rtf1\\fs${points * 2}`);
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
    const {glyphs} = PdfDocument.load(output).getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(g => g.unicode).join(""), runs.map(([text]) => text).join(""));
    const lowered = runs.flatMap(([text, sub]) => [...text].map(() => sub));
    for (const [index, glyph] of glyphs.entries()) {
      if (name === "nested reset") assert.equal(glyph.fontName, "LiberationSerif");
      const reset = name === "font color and plain" && glyph.unicode === "C";
      assert.ok(Math.abs(glyph.fontSize - (lowered[index] ? subSize : reset ? 12 : points)) < 0.001, `${glyph.unicode} size: ${glyph.fontSize}`);
      if (name === "font color and plain" && lowered[index]) assert.ok(glyph.baselineY < glyphs[0]!.baselineY);
      else assert.ok(Math.abs(glyph.baselineY - glyphs[0]!.baselineY + (lowered[index] ? name === "nested reset" ? serifDrop : drop : 0)) < 0.001);
      if (name === "font color and plain" && glyph.unicode !== "C") {
        assert.equal(glyph.fontName, "LiberationMono-BoldItalic");
        assert.deepEqual(glyph.color, {r: 1, g: 0, b: 0});
      }
    }
    });
  }
}
