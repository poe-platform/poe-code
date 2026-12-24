import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-body-leading.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, archive SHA-256
// 7aaca2e32bbd34aff48c139edd449e0dd9a5fd35f076f373fcec53f50c12aed9.
// Implicit paragraphs use Text Body's 115% leading unless the container supplies
// authored leading. Measure local baseline pitch and paragraph separation
// independently of page-origin rounding, with explicit P inheritance as a control.
for (const sample of samples) test(`HTML body leading matches recorded WASM: ${sample.name}`, async () => {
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
        assert.deepEqual(baselines.map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join("").trimEnd()), sample.lines);
        for (let index = 1; index < baselines.length - 2; index++) {
          const pitch = baselines[index]! - baselines[index + 1]!;
          assert.ok(Math.abs(pitch - sample.pitch) < 0.01, `line ${index}: expected ${sample.pitch}pt, got ${pitch}pt`);
        }
        for (const [index, expected] of sample.advances.entries()) {
          const actual = baselines[index]! - baselines[index + 1]!;
          assert.ok(Math.abs(actual - expected) < 0.01,
            `${sample.lines[index]} to ${sample.lines[index + 1]}: expected ${expected}pt, got ${actual}pt`);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("implicit lower margins preserve authored values and restore zero only before P", () => {
  const blocks = parseHtmlBlocks('<p style="margin-bottom:0pt">Before</p>' +
    '<div style="margin-bottom:0pt">Alpha</div><div>Beta</div>' +
    '<div style="margin-bottom:0pt">Gamma</div><!-- gap --><div><p>After</p></div>' +
    '<div style="margin-bottom:24pt">Delta</div><p>End</p>Tail');
  assert.deepEqual(blocks.map(block => block.text), ["Before", "Alpha", "Beta", "Gamma", "After", "Delta", "End", "Tail"]);
  assert.deepEqual(blocks.map(block => block.spaceAfter), [0, 0, 14.15, 14.15, 14.15, 24, 14.15, 14.15]);
});

test("implicit body leading resumes after specialized blocks without replacing their styles", () => {
  for (const fragment of ["<blockquote>Special<br>Style</blockquote>", "<address>Special<br>Style</address>",
    "<dl><dt>Special<br>Style</dt></dl>", "<pre>Special\nStyle</pre>", "<ul><li>Special<br>Style</li></ul>",
    "<h2>Special<br>Style</h2>"]) {
    const special = parseHtmlBlocks(fragment);
    const blocks = parseHtmlBlocks(`Start<br>Body${fragment}<div><span>End<br>Body</span></div>`);
    assert.deepEqual(blocks.slice(1, -1), special, fragment);
    for (const block of [blocks[0]!, blocks.at(-1)!]) {
      assert.deepEqual(block.lineSpacing, {line: 276, rule: "auto"}, fragment);
      assert.equal(block.spaceAfter, 14.15, "implicit paragraphs resume Text Body lower spacing");
    }
  }
  const blocks = parseHtmlBlocks('<p style="line-height:150%">Explicit<br>Height</p>Default<br>Body');
  assert.deepEqual(blocks.map(block => block.lineSpacing), [{line: 360, rule: "auto"}, {line: 276, rule: "auto"}]);
});
