import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM 24.8.8.0.0 via @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Baselines are points from page top.
const cases: {name: string; html: string; baselines: number[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-heading-spacing.json", import.meta.url), "utf8"));

for (const route of ["command", "sync"] as const)
for (const expected of cases) it(`preserves HTML heading paragraph spacing: ${expected.name} (${route})`, async () => {
  const input = new TextEncoder().encode(expected.html), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.html", input]]);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual(files.get("/input.html"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "BeforeHeadingAfter");
    const baselines = [...new Set(glyphs.map(glyph => 792 - glyph.baselineY))];
    assert.equal(baselines.length, expected.baselines.length);
    for (const [index, baseline] of baselines.entries()) assert.ok(Math.abs(baseline - expected.baselines[index]!) < 0.06,
      `baseline ${index}: ${baseline}, expected ${expected.baselines[index]}`);
  } finally {await fs.destroy();}
});

it("retains positive heading margins, declaration order and inherited line height", () => {
  const blocks = parseHtmlBlocks('<body style="line-height:150%"><p style="margin-bottom:2pt">Before</p>' +
    '<h2 style="margin:3pt 4pt 5pt 6pt!important;margin-top:90pt">Heading</h2><p style="margin-top:7pt">After</p></body>');
  assert.equal(blocks[0]!.spaceAfter, 2);
  assert.equal(blocks[1]!.spaceBefore, 90);
  assert.equal(blocks[1]!.spaceAfter, 5);
  assert.deepEqual(blocks[1]!.indent, {left: 6, right: 4, firstLine: 0});
  assert.deepEqual(blocks[1]!.lineSpacing, {line: 360, rule: "auto"});
  assert.equal(blocks[2]!.spaceBefore, 7);
});

it("adds authored positive margins on both sides of a heading", () => {
  const input = new TextEncoder().encode('<p style="margin-bottom:2pt">Before</p>' +
    '<h2 style="font-family:Arial;font-size:12pt;margin:3pt 4pt 5pt 6pt">Heading</h2>' +
    '<p style="margin-top:7pt">After</p>');
  const files = new Map([["/input.html", input]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const baselines = [...new Set(glyphs.map(glyph => 792 - glyph.baselineY))];
  for (const [index, expected] of [39.55, 60.45, 86.2].entries()) {
    assert.ok(Math.abs(baselines[index]! - expected) < 0.06, `baseline ${index}: ${baselines[index]}, expected ${expected}`);
  }
  assert.deepEqual(files.get("/input.html"), input);
});
