import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import recorded from "./html-definition-indent-cases.json" with {type: "json"};

for (const sample of recorded.cases) test(`HTML definition layout matches recorded WASM: ${sample.name}`, () => {
  const input = new TextEncoder().encode(sample.html), files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
  // List labels have an explicit spacer in our PDF runs, absent in the reference extraction.
  assert.deepEqual(lines.map(line => line.map(glyph => glyph.unicode).join("").trimEnd().replace(". Child", ".Child")), sample.lines.map(line => line.text));
  for (const [index, line] of lines.entries()) {
    const expected = sample.lines[index]!.x;
    assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.02, `${sample.name} line ${index}: expected x=${expected}, got ${line[0]!.matrix[4]}`);
    const baseline = sample.lines[index]!.y;
    // The outer closing gap and explicit inner paragraphs have separate spacing
    // rules. Recorded baselines here cover bare entries and ordinary controls.
    if (baseline !== undefined) {
      const actual = pdf.getPage(0).height - line[0]!.baselineY;
      assert.ok(Math.abs(actual - baseline) < 0.02, `${sample.name} line ${index}: expected y=${baseline}, got ${actual}`);
    }
  }
  assert.equal(runSofficeCliSync(["--headless", "--convert-to", "txt", "/input.html"], files).exitCode, 0);
  assert.equal(new TextDecoder("utf-8", {ignoreBOM: true}).decode(files.get("/input.txt")!), sample.text);
  assert.deepEqual(files.get("/input.html"), input);
});

test("definition margins honor explicit CSS and restore nested and surrounding scope", () => {
  const blocks = parseHtmlBlocks('<div style="margin-left:12pt"><dl style="margin-left:6pt">' +
    '<dt>Term</dt><dd style="margin-left:0pt">Zero</dd><dd style="margin-left:18pt">Custom' +
    '<p style="margin-left:9pt">Paragraph</p>Restored<dl><dt>ChildTerm</dt><dd>ChildDefinition</dd></dl>Tail</dd>' +
    '<dd>Default</dd></dl>Outside</div><p>After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["Term", "Zero", "Custom", "Paragraph", "Restored", "ChildTerm", "ChildDefinition", "Tail", "Default", "Outside", "After"]);
  assert.deepEqual(blocks.map(block => block.indent?.left ?? 0), [18, 18, 36, 45, 36, 36, 64.35, 36, 46.35, 12, 0]);
  assert.ok(blocks.every(block => !block.list && !block.htmlListLevel));
});

test("nested definition lists outside a definition still advance one definition margin", () => {
  const blocks = parseHtmlBlocks('<dl><dt>Term</dt><dl><dt>ChildTerm</dt><dd>ChildDefinition</dd></dl><dd>Definition</dd></dl><p>After</p>');
  assert.deepEqual(blocks.map(block => block.indent?.left ?? 0), [0, 28.35, 56.7, 28.35, 0]);
});

test("definition defaults survive CSS that only changes another margin", () => {
  for (const style of ["margin-right:12pt", "margin-top:6pt", "margin-bottom:0pt"]) {
    assert.equal(parseHtmlBlocks(`<dl><dd style="${style}">Definition</dd></dl>`)[0]!.indent?.left, 28.35, style);
  }
});

test("bare definition gaps preserve explicit margins and paragraph spacing", () => {
  const blocks = parseHtmlBlocks('<p>Before</p><dl><dt style="margin-bottom:6pt">Term</dt>' +
    '<dd style="margin-top:3pt;margin-bottom:9pt">Definition<br>Continuation</dd>' +
    '<dd style="margin-bottom:0pt">Zero</dd><dt>Next</dt><dd>Bare<p>Paragraph</p>Tail</dd>' +
    '</dl><p>After</p>Outside');
  assert.deepEqual(blocks.map(block => block.text), ["Before", "Term", "Definition\nContinuation", "Zero", "Next", "Bare", "Paragraph", "Tail", "After", "Outside"]);
  assert.deepEqual(blocks.map(block => block.spaceAfter), [14.15, 6, 9, 0, 0, 0, 14.15, 0, 14.15, undefined]);
  assert.equal(blocks[2]!.spaceBefore, 3);
  assert.equal(blocks[2]!.lineSpacing, undefined, "bare multiline definitions retain default leading");
});

test("soffice command preserves definition layout and source content", async () => {
  const sample = recorded.cases.find(sample => sample.name === "nested")!;
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const starts = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.find(glyph => glyph.baselineY === y)!.matrix[4]);
    assert.deepEqual(starts.map(x => Math.round(x * 100) / 100), sample.lines.map(line => line.x));
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.ok(Math.abs(baselines[1]! - baselines[2]! - 13.8) < 0.02);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});
