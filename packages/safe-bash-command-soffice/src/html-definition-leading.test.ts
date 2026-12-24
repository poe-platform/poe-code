import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import recorded from "./html-definition-leading-cases.json" with {type: "json"};

for (const sample of recorded.cases) test(`HTML definition leading matches recorded WASM: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const target of ["pdf", "txt"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      const output = await readFuseFile(fs, `/output/input.${target}`);
      if (target === "txt") assert.equal(new TextDecoder("utf-8", {ignoreBOM: true}).decode(output), sample.text);
      else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => ({
          y, text: glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join("").trimEnd()
        }));
        assert.equal(lines.map(line => line.text).join("").replaceAll(" ", ""), sample.text.replaceAll("\ufeff", "").replaceAll("\n", "").replaceAll(" ", ""));
        const paragraph = lines.filter(line => line.text.startsWith("Line") || line.text.startsWith("Word"));
        assert.deepEqual(paragraph.map(line => line.text), sample.lines.map(line => line.text));
        // Measure within the paragraph: opening/closing margins are independent.
        for (const [index, line] of paragraph.entries()) {
          const offset = paragraph[0]!.y - line.y;
          assert.ok(Math.abs(offset - sample.lines[index]!.offset) < 0.02,
            `${sample.name} line ${index}: expected offset ${sample.lines[index]!.offset}, got ${offset}`);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("definition paragraph leading retains CSS precedence and surrounding paragraph defaults", () => {
  const blocks = parseHtmlBlocks('<p>Before</p><dl><dt><p>Term</p></dt><dd style="line-height:150%">' +
    '<p>Inherited</p><p style="line-height:100%">Explicit</p><dl><dt><p>Nested</p></dt></dl></dd>' +
    '<dd><p style="margin-bottom:6pt">Default</p></dd></dl><p>After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["Before", "Term", "Inherited", "Explicit", "Nested", "Default", "After"]);
  assert.deepEqual(blocks.map(block => block.lineSpacing), [276, 240, 360, 240, 360, 240, 276].map(line => ({line, rule: "auto"})));
  assert.deepEqual(blocks.map(block => block.spaceAfter), [14.15, 14.15, 14.15, 14.15, 14.15, 6, 14.15]);
  assert.ok(blocks.every(block => !block.list && !block.htmlListLevel));
});
