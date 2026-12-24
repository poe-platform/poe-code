import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

for (const [label, html, font, size] of [
  ["default", "<p>Default text</p>", "Times-Roman", 12],
  ["author", '<body style="font-family:Arial;font-size:12pt"><p>Default text</p></body>', "LiberationSans", 12],
  ["heading", "<h1>Default text</h1>", "LiberationSerif-Bold", 24],
  ["pre", "<pre>Default text</pre>", "LiberationMono", 10],
  ["inherited", '<div style="font-family:Courier New;font-size:14pt"><p>Default text</p></div>', "LiberationMono", 14],
] as const) {
  test(`HTML ${label} font through the public command`, async () => {
    const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(html);
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Default text");
    assert.ok(glyphs.every(g => g.fontName === font && g.fontSize === size), JSON.stringify(glyphs.map(g => [g.fontName, g.fontSize])));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  });
}

test("HTML default serif metrics determine wrapping, with author overrides restored after spans", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode('<p>' + Array(40).fill("WW").join(" ") +
    '</p><p>A<span style="font-family:Arial">B</span>C<span style="font-family:monospace;font-size:16pt">D</span>E</p>');
  await writeFuseFile(fs, "/input.html", input);
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  const lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  // Times/Liberation Serif W is 944/1000 em: 20 pairs plus 19 spaces fit 526.95pt;
  // a twenty-first pair would exceed that width.
  // The PDF retains the wrap separator; compare visible line text, as in the
  // recorded Writer glyph-origin controls.
  assert.deepEqual([...lines.values()].map(line => line.map(g => g.unicode).join("").trimEnd()),
    [Array(20).fill("WW").join(" "), Array(20).fill("WW").join(" "), "ABCDE"]);
  assert.ok(glyphs.every(g => g.bbox[0] >= 56.7 && g.bbox[2] <= 583.652));
  assert.deepEqual(glyphs.slice(-5).map(g => [g.fontName, g.fontSize]),
    [["Times-Roman", 12], ["LiberationSans", 12], ["Times-Roman", 12], ["DejaVuSansMono", 16], ["Times-Roman", 12]]);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
});

test("HTML font family CSS retains fallback lists, quoted names, importance and normalization", () => {
  for (const style of [
    "font-family:'Missing Font', 'Times New Roman', serif",
    "font-family:Arial;font-family:serif",
    "font-family:serif!important;font-family:Arial",
    "FONT-FAMILY:/* comment */Liberation Serif",
    "font-family:serif;font-family:12pt",
  ]) {
    const [block] = parseHtmlBlocks('<p style="font-family:Arial"> A <span style="' + style + '"> B </span> C </p>');
    assert.deepEqual(block!.styles!.map(run => [block!.text!.slice(run.start, run.end), run.fontFamily]),
      [["A ", "Arial"], ["B ", style.includes("Times New Roman") || style.includes("Liberation Serif") ? "Times New Roman" : "Times-Roman"], ["C", "Arial"]], style);
  }
});
