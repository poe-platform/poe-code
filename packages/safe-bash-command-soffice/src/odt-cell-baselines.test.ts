import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0
// PDF baselines in points below the page top, measured independently with PyMuPDF.
for (const [name, baseline, size, font] of [
  ["odt-table-layout-plain", 65.25, 12, "LiberationSans"],
  ["odt-table-next-arial9", 62.45, 9, "LiberationSans"],
  ["odt-table-next-arial18", 70.9, 18, "LiberationSans"],
  ["odt-table-next-times12", 65.2, 12, "LiberationSerif"],
  ["odt-table-next-courier12", 64, 12, "LiberationMono"],
  ["odt-table-next-body-before", 79.05, 12, "LiberationSans"]
] as const) {
  it(`matches recorded Writer cell baselines and preserves row geometry: ${name}`, async () => {
    const fixture = name === "odt-table-layout-plain" ? name : `odt-cell-baselines/${name}`;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      const before = name === "odt-table-next-body-before";
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${before ? "Before" : ""}R1C1R1C2R2C1R2C2After`);
      const cells = glyphs.slice(before ? 6 : 0, before ? 22 : 16);
      for (const [index, glyph] of cells.entries()) {
        const expected = baseline + (index < 8 ? 0 : 28.8);
        assert.ok(Math.abs(page.height - glyph.baselineY - expected) < 0.1,
          `glyph ${index}: expected ${expected}, got ${page.height - glyph.baselineY}`);
        assert.equal(glyph.fontSize, size);
        assert.equal(glyph.fontName, font);
      }
      for (const row of [0, 8]) {
        assert.equal(cells[row]!.matrix[4], 54.1);
        assert.equal(cells[row + 4]!.matrix[4] - cells[row]!.matrix[4], 144);
      }
      if (before) for (const glyph of glyphs.slice(0, 6)) {
        assert.ok(Math.abs(page.height - glyph.baselineY - 65.25) < 0.1);
        assert.equal(glyph.fontSize, 12);
        assert.equal(glyph.fontName, "LiberationSans");
      }
    } finally { await fs.destroy(); }
  });
}
