import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseHtmlBlocks} from "./html.js";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

async function convert(html: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem(), source = new TextEncoder().encode(html);
  await writeFuseFile(fs, "/input.html", source);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}

// Recorded LibreOffice WASM (@matbee/libreoffice-converter 2.7.2): first
// baseline 41 -> 61pt; paragraph pitch 13.8 -> 33.8pt. Fixed table insets
// are outside this comparison. Inputs are unchanged from the recording.
{
  test(`HTML cell top margins match recorded baseline deltas (command)`, async () => {
    const cases: {top: number; html: string; baselinePitch: number}[] = JSON.parse(
      await readFile(new URL("./fixtures/html-cell-margin-top.json", import.meta.url), "utf8"));
    const baselines: number[][] = [];
    for (const entry of cases) {
      const glyphs = await convert(entry.html, "command");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
      const positions = glyphs.map(glyph => glyph.baselineY);
      for (let index = 1; index < positions.length; index++) {
        assert.ok(Math.abs(positions[index - 1]! - positions[index]! - entry.baselinePitch) < 0.01, `${entry.top}: ${positions}`);
      }
      baselines.push(positions);
    }
    assert.ok(Math.abs(baselines[0]![0]! - baselines[1]![0]! - 20) < 0.01);
  });

  test(`HTML cell combined margins match recorded WASM pitches (command)`, async () => {
    let neighbor: number | undefined;
    let first: number | undefined;
    // Recorded paired controls: reversed and equal authored sides are additive.
    for (const [top, bottom, pitch] of [[0, 0, 13.8], [8, 20, 41.8], [20, 8, 41.8], [20, 30, 63.8], [30, 20, 63.8], [12, 12, 37.8]]) {
      const glyphs = await convert(`<table><tr><td valign="top" style="font-family:Arial;font-size:12pt">${["A", "B", "C"].map(text => `<p style="margin-top:${top}pt;margin-bottom:${bottom}pt">${text}</p>`).join("")}</td><td valign="top" style="font-family:Arial;font-size:12pt">Neighbor</td></tr></table><p>After</p>`, "command");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCNeighborAfter");
      const y = glyphs.map(glyph => glyph.baselineY);
      first ??= y[0]!;
      neighbor ??= y[3]!;
      assert.ok(Math.abs(first - y[0]! - top!) < 0.01);
      assert.equal(y[3], neighbor);
      for (let index = 1; index < 3; index++) {
        assert.ok(Math.abs(y[index - 1]! - y[index]! - pitch!) < 0.01, `${top}/${bottom}: ${y}`);
      }
    }
  });

  test(`HTML cell top margins add to bottom spacing and leave line pitch intact (command)`, async () => {
    for (const bottom of [0, 8, 30]) {
      const glyphs = await convert(`<table valign="top"><tr><td style="font-family:Arial;font-size:12pt"><p style="margin:0pt 0pt ${bottom}pt">A<br>B</p><p style="margin:20pt 0pt 0pt">C<br>D</p><p style="margin:0pt">E</p></td><td style="font-family:Arial;font-size:12pt"><p style="margin:0pt">X</p><p style="margin:0pt">Y</p></td></tr></table>`, "command");
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCDEXY");
      const y = glyphs.map(glyph => glyph.baselineY);
      for (const [left, right, pitch] of [[0, 1, 13.8], [1, 2, 13.8 + bottom + 20], [2, 3, 13.8], [3, 4, 13.8], [5, 6, 13.8]]) {
        assert.ok(Math.abs(y[left!]! - y[right!]! - pitch!) < 0.01, `${bottom}: ${y}`);
      }
      assert.equal(y[0], y[5]);
    }
  });
}

test("HTML cell margins preserve declaration order, zero, defaults and paragraph scope", () => {
  for (const [style, before] of [
    ["margin-top:20pt", 20],
    ["margin-top:20pt;margin-top:0", 20],
    ["margin-top:20pt;margin-top:0pt", 0],
    ["margin-top:0pt!important;margin:20pt", 20],
    ["margin:20pt!important;margin-top:0", 20],
    ["margin-top:20pt;margin-top:invalid", 20],
    ["margin-top:26.666666666666668px", 20],
    ["", 0],
  ] as const) {
    const [table, body] = parseHtmlBlocks(`<table><tr><td style="margin-top:90pt"><p style="${style};margin-bottom:0pt">A<span style="margin-top:90pt">B</span></p><p style="margin:0pt">C</p></td><td><p>D</p></td></tr></table><p style="margin-top:20pt;margin-bottom:8pt">Body</p>`);
    const cells = table!.cellParagraphs![0]!;
    assert.equal(cells[0]![0]!.before, before, style);
    assert.equal(cells[0]![1]!.before, cells[0]![0]!.after, style);
    assert.equal(cells[1]![0]!.before, 0, style);
    assert.equal(body!.spaceBefore, 20);
    assert.equal(body!.spaceAfter, 8);
  }
});
