import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

for (const [name, html, separation] of [
  ["ordinary paragraphs", "<p>First paragraph</p><p>Second paragraph</p>", 30],
  ["hard break", "<p>First paragraph<br>Second paragraph</p>", 15.85],
  ["unitless zero margins", '<p style="margin:0">First paragraph</p><p style="margin:0">Second paragraph</p>', 30],
  ["explicit zero margins", '<p style="margin:0pt">First paragraph</p><p style="margin:0pt">Second paragraph</p>', 15.85],
  ["explicit bottom", '<p style="margin-bottom:20pt">First paragraph</p><p>Second paragraph</p>', 35.85],
  ["additive margins", '<p style="margin:0 0 8pt">First paragraph</p><p style="margin-top:20pt">Second paragraph</p>', 43.85],
  ["larger font", '<body style="font-size:24pt"><p>First paragraph</p><p>Second paragraph</p></body>', 45.9],
] as const) test(`HTML paragraph spacing: ${name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = name === "ordinary paragraphs"
    ? await readFile(new URL("./fixtures/html-paragraph-spacing/input.html", import.meta.url)) : new TextEncoder().encode(html);
  await writeFuseFile(fs, "/input.html", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.html"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "First paragraphSecond paragraph");
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, 2);
  assert.ok(Math.abs(baselines[0]! - baselines[1]! - separation) < 0.06, String(baselines));
  if (name === "ordinary paragraphs") {
    const reference = PdfDocument.load(await readFile(new URL("./fixtures/html-paragraph-spacing/reference.pdf", import.meta.url)));
    const expected = [...new Set(reference.getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY))];
    assert.ok(Math.abs((baselines[0]! - baselines[1]!) - (expected[0]! - expected[1]!)) < 0.06);
  }
  assert.equal(Buffer.compare(await readFuseFile(fs, "/input.html"), input), 0);
});

test("paragraph margins retain declaration order, units and inline text order without inheritance", () => {
  for (const [style, after] of [["margin:0pt!important;margin-bottom:20pt", 20], ["margin-bottom:0pt!important;margin:20pt", 20], ["margin:0pt;margin-bottom:invalid", 0]] as const) {
    assert.equal(parseHtmlBlocks(`<p style="${style}">A</p>`)[0]!.spaceAfter, after, style);
  }
  for (const value of ["1in", "72pt", "96px", "2.54cm", "25.4mm"]) {
    assert.equal(parseHtmlBlocks(`<p style="margin-bottom:${value}">A</p>`)[0]!.spaceAfter, 72);
  }
  const blocks = parseHtmlBlocks('<div style="margin:90pt">Before<p style="margin:2pt 4pt 6pt 8pt">A<span style="margin:100pt;color:#f00">B</span>C<br>D</p>After<p>E</p></div>');
  assert.deepEqual(blocks.map(b => b.text), ["Before", "ABC\nD", "After", "E"]);
  assert.equal(blocks[1]!.spaceBefore, 2);
  assert.equal(blocks[1]!.spaceAfter, 6);
  assert.equal(blocks[2]!.spaceAfter, undefined);
  assert.equal(blocks[3]!.spaceAfter, 283 / 20);
});
