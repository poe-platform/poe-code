import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import samples from "./fixtures/html-quote-spacing.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Quotations uses a
// 283-twip lower margin; authored 0/24pt replace it. Compare local baseline
// advances so page-origin rounding does not affect the spacing assertions.
for (const sample of samples) test(`HTML quotation lower spacing: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.html).digest("hex"), sample.inputSha256);
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["txt", "pdf"]) {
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
