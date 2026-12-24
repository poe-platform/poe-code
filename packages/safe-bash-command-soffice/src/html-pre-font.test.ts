import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./html-pre-font-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Repeated spaces and
// the closing lower margin are separate behaviors; compare font runs here.
for (const sample of cases) test(`HTML pre fonts match recorded Writer output: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const format of ["pdf", "txt"]) {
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
        const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
        const lines = new Map<number, (typeof glyphs)[number][]>();
        for (const glyph of glyphs) {
          if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
          lines.get(glyph.baselineY)!.push(glyph);
        }
        const pre = [...lines.values()].slice(1, -1);
        assert.deepEqual(pre.map(line => [...new Set(line.map(g => g.fontName))]), sample.fonts);
        assert.deepEqual([...lines.keys()].slice(1, -1).map(y => Math.round((page.height - y) * 100) / 100), sample.baselines);
        assert.deepEqual([...lines.values()].map(line => line.filter(g => g.unicode.trim()).map(g => g.unicode).join("")),
          sample.text.trimEnd().split("\n").map(line => line.split(" ").join("")));
        assert.ok(pre.flat().every(g => g.fontSize === 10));
        assert.ok([...lines.values()].filter((_, i) => i === 0 || i === lines.size - 1).flat().every(g => g.fontName === "Times-Roman" && g.fontSize === 12));
      }
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    }
  } finally {await fs.destroy();}
});

test("HTML pre inherits the fixed font across gaps, color, size, emphasis and explicit family overrides", () => {
  const html = '<p>Before</p><pre>A<b>B<i>C</i></b>D<span style="color:#ff0000">E</span>F' +
    '<span style="font-size:14pt">G</span>H<span style="font-family:Arial">I<b>J</b></span>K</pre><p>After</p>';
  const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeABCDEFGHIJKAfter");
  const pre = glyphs.slice(6, -5);
  assert.deepEqual(pre.map(g => g.fontName), ["LiberationMono", "LiberationMono-Bold", "LiberationMono-BoldItalic",
    "LiberationMono", "LiberationMono", "LiberationMono", "LiberationMono", "LiberationMono", "LiberationSans", "LiberationSans-Bold", "LiberationMono"]);
  assert.deepEqual(pre.map(g => g.fontSize), [10, 10, 10, 10, 10, 10, 14, 10, 10, 10, 10]);
  assert.ok([...glyphs.slice(0, 6), ...glyphs.slice(-5)].every(g => g.fontName === "Times-Roman" && g.fontSize === 12));
});
