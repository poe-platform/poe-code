import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand} from "./index.js";
import cases from "./html-pre-newline-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare the following
// paragraph's displacement to the no-terminal-newline control: its default
// lower margin is a separate behavior from consuming one terminal newline.
for (const format of ["txt", "pdf"]) test(`HTML pre newlines match recorded Writer ${format}`, async () => {
  let controlAfter = 0;
  for (const sample of cases) {
    const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.html", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, sample.name);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "txt") assert.equal(new TextDecoder().decode(output), sample.text, sample.name);
      else {
        const pdf = PdfDocument.load(output), page = pdf.getPage(0);
        assert.equal(pdf.pageCount, 1, sample.name);
        const glyphs = page.evaluateDisplayList().glyphs;
        const lines = new Map<number, string>();
        for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
        assert.deepEqual([...lines.values()], sample.text.trimEnd().split("\n").filter(Boolean), sample.name);
        const baselines = [...lines.keys()].map(y => Math.round((page.height - y) * 100) / 100);
        assert.deepEqual(baselines.slice(1, -1), sample.preBaselines, sample.name);
        const after = baselines.at(-1)!;
        if (sample.name === "leading-newline") controlAfter = after;
        assert.ok(Math.abs(after - controlAfter - sample.afterDelta) < 0.01, `${sample.name}: following paragraph displacement`);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    } finally {await fs.destroy();}
  }
});

test("HTML pre consumes one terminal LF while retaining spaces, scoped styles and bookmarks", () => {
  const blocks = parseHtmlBlocks('<pre>\r\n  A  <b>B\n</b><i>C\r\n\r\n</i><span id="end"></span></pre>' +
    '<pre>Tail\n  </pre><pre>Next\n</pre><p>After<br><br></p>');
  assert.deepEqual(blocks.map(block => block.text), ["  A  B", "C", "", "Tail", "  ", "Next", "After"]);
  const pre = blocks[0]!;
  assert.deepEqual(pre.styles!.filter(style => style.bold).map(style => pre.text!.slice(style.start, style.end)), ["B"]);
  assert.deepEqual(blocks[1]!.styles!.filter(style => style.italic).map(style => blocks[1]!.text!.slice(style.start, style.end)), ["C"]);
  assert.deepEqual(blocks[2]!.bookmarks, [{name: "end", offset: 0, start: true}, {name: "end", offset: 0, start: false}]);
  for (const block of blocks) for (const style of block.styles ?? []) {
    assert.ok(style.start < style.end && style.end <= block.text!.length, "styles stay within retained text");
  }
});
