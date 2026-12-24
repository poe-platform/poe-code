import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import reference from "./html-implicit-line-height-cases.json" with {type: "json"};

for (const {name, html, baselines} of reference.cases) {
  test(`HTML implicit line height matches recorded WASM: ${name}`, async () => {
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
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeAlphaBetaAfter");
      const actual = [...new Set(glyphs.map(glyph => page.height - glyph.baselineY))];
      assert.equal(actual.length, baselines.length);
      for (const [index, baseline] of actual.entries()) {
        assert.ok(Math.abs(baseline - baselines[index]!) < 0.01, `${name}: ${actual}`);
        const first = glyphs.find(glyph => page.height - glyph.baselineY === baseline)!;
        assert.ok(Math.abs(first.matrix[4] - 56.8) < 0.01, String(first.matrix[4]));
        assert.equal(first.fontSize, 12);
      }
    } finally { await fs.destroy(); }
  });
}

test("HTML inline minimum height stays on its implicit paragraph", () => {
  const blocks = parseHtmlBlocks('<span style="line-height:24pt">A<br>B</span><p>C<span style="line-height:36pt">D</span></p><div>E<br>F</div>');
  assert.deepEqual(blocks.map(block => block.lineSpacing), [
    {line: 480, rule: "atLeast"}, {line: 276, rule: "auto"}, {line: 276, rule: "auto"}
  ]);
  for (const block of blocks) for (const run of block.styles ?? []) assert.equal("lineSpacing" in run, false);
});
