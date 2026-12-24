import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-address-leading.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, archive SHA-256
// 17fbb1702d988851ba643b9873c35ec40710133ec5281bac07598a3dee416267.
// Sender inherits Standard leading, including inner paragraphs. Compare only
// their baseline pitch; address opening and closing margins are independent.
for (const sample of samples) test(`HTML address leading matches recorded WASM: ${sample.name}`, async () => {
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
        const pitch = baselines[1]! - baselines[2]!;
        assert.ok(Math.abs(pitch - sample.pitch) < 0.01, `expected ${sample.pitch}pt, got ${pitch}pt`);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("address paragraph leading preserves authored heights, normal posture and sibling defaults", () => {
  const blocks = parseHtmlBlocks('<p>Before</p><address><div><p style="font-style:normal">Normal</p></div>' +
    '<address><p>Nested</p></address><p>Outer</p></address>' +
    '<address style="line-height:150%"><p>Inherited</p><p style="line-height:100%">Override</p>' +
    '<p style="line-height:normal">NormalHeight</p><p style="line-height:24pt">Absolute</p></address>' +
    '<p style="font-style:italic">After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["Before", "Normal", "Nested", "Outer", "Inherited", "Override", "NormalHeight", "Absolute", "After"]);
  assert.deepEqual(blocks.map(block => block.lineSpacing), [276, 240, 240, 240, 360, 240, 360, 480, 276]
    .map((line, index) => ({line, rule: index === 7 ? "atLeast" : "auto"})));
  assert.equal(blocks[1]!.styles![0]!.italic, false);
  assert.ok(blocks.slice(2).every(block => block.styles![0]!.italic));
  assert.ok(blocks.every(block => block.spaceAfter === 14.15));
});
