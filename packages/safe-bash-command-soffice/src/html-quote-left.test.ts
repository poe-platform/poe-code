import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-quote-left.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts. Compare
// relative x positions: page origins differ by 0.1pt. Right indentation,
// leading and lower spacing are outside these assertions.
function checkLeft(bytes: Uint8Array, sample: typeof samples[number]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
  assert.deepEqual(lines.map(line => line.map(glyph => glyph.unicode).join("")), sample.texts);
  const origin = lines[0]![0]!.matrix[4];
  for (const [index, line] of lines.entries()) assert.ok(Math.abs(line[0]!.matrix[4] - origin - sample.left[index]!) < 0.02,
    `${sample.name}: ${sample.texts[index]} left offset ${line[0]!.matrix[4] - origin}, expected ${sample.left[index]}`);
}

for (const sample of samples) test(`HTML quotation left indentation through public command: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    checkLeft(await readFuseFile(fs, "/output/input.pdf"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt"]) test(`HTML quotation left indentation survives ${format.toUpperCase()} reread`, async () => {
  for (const name of ["blocks-nested", "blocks-left24", "controls-two-p", "controls-nested-left0", "reduced-quote-left0-second"]) {
    const sample = samples.find(sample => sample.name === name)!;
    const files = new Map([["/input.html", new TextEncoder().encode(sample.html)]]);
    const converted = await runSofficeCli(["--convert-to", format, "/input.html"], files);
    assert.equal(converted.exitCode, 0, converted.stderr);
    const reread = await runSofficeCli(["--convert-to", "pdf", `/input.${format}`], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    checkLeft(files.get("/input.pdf")!, sample);
  }
});

test("quotation indentation applies to every wrapped line and restores following text", async () => {
  const text = Array.from({length: 100}, (_, index) => `Word${index + 1}`).join(" ");
  const files = new Map([["/input.html", new TextEncoder().encode(`<p>Before</p><blockquote>${text}</blockquote><p>After</p>`)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
  assert.ok(lines.length > 3);
  assert.equal(lines.slice(1, -1).map(line => line.map(glyph => glyph.unicode).join("").trim()).join(" "), text);
  const origin = lines[0]![0]!.matrix[4];
  for (const line of lines.slice(1, -1)) assert.ok(Math.abs(line[0]!.matrix[4] - origin - 28.35) < 0.02);
  assert.ok(Math.abs(lines.at(-1)![0]!.matrix[4] - origin) < 0.02);
});

test("quotation left context accounts for authored right margins", () => {
  // Effective ODT left properties from the recorded right-aligned controls.
  for (const [css, expected] of [["margin-right:24pt", 28.35], ["margin-right:0pt", 0], ["margin-right:-12pt", 0]] as const) {
    const blocks = parseHtmlBlocks(`<blockquote style="${css}">Alpha<br>Beta</blockquote>`);
    assert.equal(blocks[0]!.indent?.left ?? 0, expected);
  }
});

test("quotation indentation preserves paragraph spacing and first-line offsets", () => {
  const paragraph = '<p style="text-indent:-12pt;margin-right:24pt;line-height:150%;margin-bottom:6pt">Alpha<br>Beta</p>';
  const plain = parseHtmlBlocks(paragraph), quoted = parseHtmlBlocks(`<blockquote>${paragraph}</blockquote>`);
  assert.equal(quoted[0]!.indent?.left, 28.35);
  assert.equal(quoted[0]!.indent?.right, 52.35);
  quoted[0]!.indent = {...quoted[0]!.indent!, left: plain[0]!.indent!.left, right: plain[0]!.indent!.right!};
  assert.deepEqual(quoted, plain);
});
