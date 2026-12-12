import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

// Recorded LibreOffice WASM controls: points below the page's top edge.
for (const [name, baselines] of [
  ["odt-table-layout-vertical-bottom", [123.45, 195.45]],
  ["odt-cell-vertical-next-top", [65.25, 137.25]],
  ["odt-cell-vertical-next-middle", [94.35, 166.35]],
  ["odt-cell-vertical-next-bottom-padding6", [117.45, 189.45]],
  ["odt-cell-vertical-next-middle-courier", [93.2, 165.2]],
  ["odt-cell-vertical-next-bottom-courier", [122.4, 194.4]],
  ["odt-cell-vertical-next-middle-two-lines", [87.45, 101.25, 159.45, 173.25]]
] as const) {
  it(`places ${name} using the complete font line box`, async () => {
    const input = await readFile(new URL(`./fixtures/odt-cell-vertical/${name}.odt`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), new Uint8Array(input));
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      const actual = [...new Set(display.glyphs.map(glyph => page.height - glyph.baselineY))];
      assert.equal(actual.length, baselines.length + 1);
      for (const [index, expected] of baselines.entries())
        assert.ok(Math.abs(actual[index]! - expected) < 0.1, `baseline ${index}: ${actual[index]} != ${expected}`);
      // Keep the following paragraph fixed; its separate post-table gap is unchanged.
      assert.equal(display.glyphs.slice(-5).map(glyph => glyph.unicode).join(""), "After");
      assert.ok(Math.abs(actual.at(-1)! - (name.endsWith("courier") ? 222 : 223.25)) < 0.01);
    } finally { await fs.destroy(); }
  });
}
