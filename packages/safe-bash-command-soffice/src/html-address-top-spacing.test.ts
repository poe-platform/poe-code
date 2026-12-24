import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-address-top-spacing.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, archive SHA-256
// 17fbb1702d988851ba643b9873c35ec40710133ec5281bac07598a3dee416267.
// Authored top margins add to the preceding paragraph gap; internal leading
// and the following paragraph gap retain their recorded values.
for (const sample of samples) test(`HTML address top spacing matches recorded WASM: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.html).digest("hex"), sample.inputSha256);
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["pdf", "txt"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
        assert.deepEqual(baselines.map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join("")), sample.lines);
        for (const [index, expected] of sample.advances.entries()) {
          const actual = baselines[index]! - baselines[index + 1]!;
          assert.ok(Math.abs(actual - expected) < 0.01,
            `${sample.lines[index]} to ${sample.lines[index + 1]}: ${actual}pt, expected ${expected}pt`);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("address top spacing stays local and preserves lower margins and normal overrides", () => {
  const blocks = parseHtmlBlocks('<p>Before</p><address style="margin-top:24pt;margin-bottom:6pt">' +
    'Alpha<span style="font-style:normal">Target</span>Beta</address>' +
    '<p>After</p><address style="margin-top:6pt;margin-top:0pt">Reset</address><p>End</p>');
  assert.deepEqual(blocks.map(block => block.text), ["Before", "AlphaTargetBeta", "After", "Reset", "End"]);
  assert.deepEqual(blocks.map(block => block.spaceBefore), [0, 24, 0, 0, 0]);
  assert.deepEqual(blocks.map(block => block.spaceAfter), [14.15, 6, 14.15, 14.15, 14.15]);
  assert.deepEqual(blocks[1]!.styles!.map(run => [run.start, run.end, run.italic]),
    [[0, 5, true], [5, 11, false], [11, 15, true]]);
  for (const index of [0, 2, 4]) assert.deepEqual(blocks[index]!.lineSpacing, {line: 276, rule: "auto"});
});
