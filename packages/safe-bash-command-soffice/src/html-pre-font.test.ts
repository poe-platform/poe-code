import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import cases from "./html-pre-font-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM with pinned fonts,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The closing lower
// margin is a separate behavior; compare preformatted text and font runs here.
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
        assert.deepEqual([...lines.values()].map(line => line.map(g => g.unicode).join("")),
          sample.text.trimEnd().split("\n"));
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

for (const content of [
  "\n  Alpha <b> </b> Beta  \n\n <i>Gamma</i>  ",
  `${"Alpha  ".repeat(15)}<b>Beta</b>  `,
  `${" ".repeat(90)}<b>Beta</b>`
]) test(`HTML styled pre retains every space through layout: ${JSON.stringify(content)}`, () => {
  const html = `<p>Before  text</p><pre style="color:#ff0000">${content}</pre><p>After  text</p>`;
  const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const pre = glyphs.filter(g => g.fontSize === 10);
  const text = content.replaceAll("<b>", "").replaceAll("</b>", "").replaceAll("<i>", "").replaceAll("</i>", "");
  assert.equal(pre.map(g => g.unicode).join(""), text.replaceAll("\n", ""));
  assert.equal(glyphs.filter(g => g.fontSize === 12).map(g => g.unicode).join(""), "Before textAfter text");
  if (content.startsWith("\n")) {
    const alpha = pre.find(g => g.unicode === "A")!, gamma = pre.find(g => g.unicode === "G")!;
    assert.ok(Math.abs(alpha.baselineY - gamma.baselineY - 22.7) < 0.01);
    assert.ok(Math.abs(alpha.matrix[4] - pre[0]!.matrix[4] - 12) < 0.01);
    assert.ok(pre.find(g => g.unicode === "G")!.fontName.includes("Italic"));
  } else assert.ok(new Set(pre.map(g => g.baselineY)).size > 1, "long pre text still wraps");
});
