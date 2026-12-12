import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2), core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
// Positive rise is above the body's baseline. Diamond uses DejaVu Sans in both PDFs.
// The extra star and Arial-diamond controls distinguish the logical bullet font
// from per-glyph fallback: the same DejaVu face can have different anchors.
for (const [face, size, rise] of [
  ["arial", 11, 2.55099], ["arial", 18, 0.02802],
  ["times", 11, 2.60800], ["times", 18, 0.19901],
  ["diamond", 11, 2.04102], ["diamond", 18, -0.67999],
  ["star", 18, -0.68000], ["diamond-arial", 18, 0.02800],
  ...["default", "Arial", "NotoSans", "NotoSerif"].flatMap(font =>
    ["diamond", "star"].flatMap(symbol => [11, 18].map(size =>
      [`adjacent-${font}-${symbol}`, size, font === "Arial" ? (size === 11 ? 2.55099 : 0.02802) : (size === 11 ? 2.04102 : -0.67999)] as const)))
] as const) {
  for (const route of ["command", "file"] as const) {
    it(`anchors the ${size}pt ${face} symbol relative to its body (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-marker-baseline/odp-marker-${face.startsWith("adjacent-") ? "" : "baseline-"}${face}-${size}.odp`, import.meta.url)));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odp", input);
        const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
        let diagnostic = "";
        const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
        });
        assert.equal(result.exitCode, 0, diagnostic);
        assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const character = face.includes("star") ? "★" : face.includes("diamond") ? "◆" : "•";
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${character}Alpha${character}Beta`);
        for (const [offset, baseline] of [[0, 448.129], [6, 427.975]] as const) {
          const marker = glyphs[offset]!, body = glyphs[offset + 1]!;
          assert.equal(marker.fontName, character !== "•" ? "DejaVuSans" : face === "times" ? "Times-Roman" : "Helvetica");
          assert.equal(marker.fontSize, size);
          assert.deepEqual(marker.color, {r: 0, g: 0, b: 0});
          assert.ok(Math.abs(marker.matrix[4] - 97.08662) < 0.001);
          assert.ok(Math.abs(body.matrix[4] - 115.08662) < 0.001);
          assert.ok(Math.abs(body.baselineY - baseline) < 0.001, `body baseline: ${body.baselineY}`);
          assert.ok(Math.abs(marker.baselineY - body.baselineY - rise) < (character !== "•" && !face.includes("Arial") ? 0.1 : 0.13),
            `expected rise ${rise}, got ${marker.baselineY - body.baselineY}`);
        }
        for (const glyph of glyphs.filter(glyph => glyph.unicode !== character)) {
          assert.equal(glyph.fontName, "Helvetica");
          assert.equal(glyph.fontSize, 18);
          assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
        }
      } finally { await fs.destroy(); }
    });
  }
}
