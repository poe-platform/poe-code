import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-address-lower-spacing.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, archive SHA-256
// 17fbb1702d988851ba643b9873c35ec40710133ec5281bac07598a3dee416267.
// Opening P restores a zero address lower margin to 283 twips; naked text
// and adjacent addresses keep zero. Positive authored margins survive both.
// Null advances exclude the naked Tail paragraph's independent body spacing.
for (const sample of samples) test(`HTML address lower spacing matches recorded WASM: ${sample.name}`, async () => {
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
          if (expected === null) continue;
          const actual = baselines[index]! - baselines[index + 1]!;
          assert.ok(Math.abs(actual - expected) < 0.01,
            `${sample.lines[index]} to ${sample.lines[index + 1]}: ${actual}pt, expected ${expected}pt`);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("address lower spacing stays local to its preceding paragraph", () => {
  const blocks = parseHtmlBlocks('<p style="margin-bottom:0pt">Before</p>' +
    '<address>Alpha</address>\n<!-- gap --><div><p>After</p></div>' +
    '<address style="margin-bottom:24pt">Beta</address>Tail<p>End</p>' +
    '<address><h1 style="margin-bottom:0pt">Heading</h1></address><p>Final</p>');
  assert.deepEqual(blocks.map(block => block.text), ["Before", "Alpha", "After", "Beta", "Tail", "End", "Heading", "Final"]);
  assert.deepEqual(blocks.map(block => block.spaceAfter), [0, 14.15, 14.15, 24, undefined, 14.15, 0, 14.15]);
});
