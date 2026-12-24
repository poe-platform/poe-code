import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import reference from "./html-minimum-line-height-cases.json" with {type: "json"};

for (const {name, html, fontSize, baselines} of reference.cases) {
  test(`HTML minimum line height matches recorded WASM: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(html);
    try {
      await writeFuseFile(fs, "/input.html", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeAlphaBetaGammaAfter");
      // The following paragraph's margin is independent of the line-height floor.
      const paragraph = glyphs.slice("Before".length, -"After".length);
      assert.ok(paragraph.every(glyph => glyph.fontSize === fontSize));
      const actual = [...new Set(paragraph.map(glyph => page.height - glyph.baselineY))];
      assert.equal(actual.length, baselines.length);
      for (const [index, baseline] of actual.entries()) {
        assert.ok(Math.abs(baseline - baselines[index]!) < 0.01, `${name}: ${actual}`);
      }
    } finally { await fs.destroy(); }
  });
}

test("HTML absolute line heights clamp at Writer's 142-twip minimum", () => {
  for (const [height, line] of [["7.05pt", 142], ["7.1pt", 142], ["7.15pt", 143], ["2.5mm", 142]] as const) {
    const [block] = parseHtmlBlocks(`<p style="font-size:4pt;line-height:${height}">A</p>`);
    assert.deepEqual(block!.lineSpacing, {line, rule: "atLeast"});
  }
});
