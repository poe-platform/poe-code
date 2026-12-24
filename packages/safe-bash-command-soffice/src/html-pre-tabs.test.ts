import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand} from "./index.js";
import cases from "./html-pre-tabs-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Tab expansion is
// independent of font size, and spans share the current preformatted column.
for (const sample of cases) test(`HTML pre tabs match recorded Writer output: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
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
        const lines = new Map<number, (typeof glyphs)[number][]>();
        for (const glyph of glyphs) {
          if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
          lines.get(glyph.baselineY)!.push(glyph);
        }
        assert.deepEqual([...lines.values()].map(line => line.map(g => g.unicode).join("")), sample.text.trimEnd().split("\n"));
        const pre = [...lines.values()].slice(1, -1), size = sample.name === "tab-size14" ? 14 : 10;
        for (const line of pre) for (const [column, glyph] of line.entries()) {
          assert.equal(glyph.fontSize, size);
          assert.ok(Math.abs(glyph.matrix[4] - line[0]!.matrix[4] - column * size * 0.6) < 0.01, "expanded spaces occupy fixed-width columns");
        }
        if (sample.name === "tab-span") assert.deepEqual(pre[0]!.map(g => g.fontName), [
          ...Array<string>(2).fill("LiberationMono"), ...Array<string>(7).fill("LiberationMono-Bold"), ...Array<string>(8).fill("LiberationMono")
        ]);
        assert.ok([...lines.values()].filter((_, i) => i === 0 || i === lines.size - 1).flat().every(g => g.fontName === "Times-Roman" && g.fontSize === 12));
      }
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    }
  } finally {await fs.destroy();}
});

test("HTML pre tab columns reset at newlines, breaks and new blocks without changing body whitespace", () => {
  const blocks = parseHtmlBlocks('<p>Before\t text</p><pre>\nA<span>&#9;<b>B</b></span>\tC\r\n\n\tD<br>\t<i>E</i>  </pre>' +
    '<pre>\tF</pre><p>After\t text</p>');
  assert.deepEqual(blocks.map(block => block.text), ["Before text", "A       B       C", "", "        D", "        E  ", "        F", "After text"]);
  const pre = blocks[1]!;
  const bold = pre.styles!.filter(style => style.bold).map(style => pre.text!.slice(style.start, style.end));
  const italic = blocks[4]!.styles!.filter(style => style.italic).map(style => blocks[4]!.text!.slice(style.start, style.end));
  assert.deepEqual(bold, ["B"]);
  assert.deepEqual(italic, ["E"]);
});

test("expanded HTML pre tabs obey the output byte limit without replacing existing output", async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(`<pre>${"\t".repeat(8)}</pre>`);
  const previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(async () => createSofficeCommand({limits: {maxOutputBytes: 32}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "txt", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
  } finally {await fs.destroy();}
});
