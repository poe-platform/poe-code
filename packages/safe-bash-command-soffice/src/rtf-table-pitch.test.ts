import assert from "node:assert/strict";
import { it } from "node:test";
import { parseContentOperators, PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

// Recorded ten-row LibreOffice WASM 24.8.8.0.0 controls, in points from page top.
// A one-twip error per row must not accumulate into the following paragraph.
for (const [size, firstY, pitch] of [[8, 79.5, 9.2], [12, 83.25, 13.8], [24, 94.55, 27.6], [36, 105.8, 41.4]] as const) {
  it(`keeps all ten ${size}pt RTF rows and the following paragraph on the recorded baselines`, async () => {
    const rows = Array.from({length: 10}, (_, index) => index + 1);
    const source = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\f0\fs` + size * 2 + " " +
      rows.map(row => String.raw`\trowd\trgaph0\trleft0\cellx1440\cellx5760\pard\intbl R${row}\cell B${row}\cell\row`).join("") + String.raw`\pard After table\par}`);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", source);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), rows.map(row => `R${row}B${row}`).join("") + "After table");
      assert.ok(glyphs.every(glyph => glyph.fontSize === size));
      const origins = glyphs.filter(glyph => ["R", "B", "A"].includes(glyph.unicode));
      assert.equal(origins.length, 21);
      for (const [index, glyph] of origins.entries()) {
        const expected = firstY + Math.floor(index / 2) * pitch;
        assert.ok(Math.abs(page.height - glyph.baselineY - expected) < 0.01,
          `${glyph.unicode} at row ${Math.floor(index / 2) + 1}: ${page.height - glyph.baselineY} != ${expected}`);
        assert.equal(glyph.matrix[4], index < 20 ? index % 2 ? 144 : 72 : 72.1);
      }
      assert.ok([...parseContentOperators(page.getRawContentStream())].every(command => !["S", "W", "W*"].includes(command.operator)));
    } finally { await fs.destroy(); }
  });
}
