import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseHtmlBlocks } from "./html.js";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><body>${body}</body></html>`);
  await writeFuseFile(fs, "/input.html", source);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

test("HTML cells retain paragraph boundaries separately from breaks and whitespace", () => {
  const [table] = parseHtmlBlocks("<table><tr><td><p>First</p> <p>Second<br>Third</p><p>Fourth</p></td><td>Plain text</td></tr></table>");
  assert.deepEqual(table!.cellParagraphs![0]![0]!.map(paragraph => paragraph.text), ["First", "Second\nThird", "Fourth"]);
  assert.deepEqual(table!.rows, [["First Second\nThird Fourth", "Plain text"]]);
});

// Recorded LibreOffice WASM keeps p baselines farther apart than br baselines;
// plain whitespace remains on one line. Font and table-border parity are separate.
for (const route of ["command", "file"] as const) {
  test(`HTML cell paragraph pitch differs from breaks and spaces (${route})`, async () => {
    const displays = [];
    for (const content of ["<p>First</p><p>Second</p>", "First<br>Second", "First Second"]) {
      displays.push(await convert(`<table><tr><td>${content}</td></tr></table>`, route));
    }
    const pitches = displays.map(display => display.glyphs[0]!.baselineY - display.glyphs.find(glyph => glyph.unicode === "S")!.baselineY);
    assert.ok(pitches[0]! > pitches[1]!);
    assert.ok(pitches[1]! > 0);
    assert.equal(pitches[2], 0);
    assert.deepEqual(displays.map(display => display.glyphs.map(glyph => glyph.unicode).join("")), ["FirstSecond", "FirstSecond", "First Second"]);
    const body = await convert("<p>First</p><p>Second</p>", route);
    assert.equal(body.glyphs.map(glyph => glyph.unicode).join(""), "FirstSecond");
    assert.ok(body.glyphs[0]!.baselineY > body.glyphs[5]!.baselineY);
  });

  test(`HTML cells keep three styled paragraphs, adjacent cells and following rows apart (${route})`, async () => {
    const display = await convert('<table valign="top"><tr><td><p><b>First</b></p><p><i>Second</i><br>Continued</p><p>Third</p></td><td><p>Neighbor</p><p>Beside</p></td></tr><tr><td>Next</td><td>Row</td></tr></table><p>Body</p>', route);
    const text = display.glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(text, "FirstSecondContinuedThirdNeighborBesideNextRowBody");
    const glyph = (word: string) => display.glyphs[text.indexOf(word)]!;
    const pitch = glyph("First").baselineY - glyph("Second").baselineY;
    const linePitch = glyph("Second").baselineY - glyph("Continued").baselineY;
    assert.ok(pitch > linePitch && linePitch > 0);
    assert.ok(Math.abs(glyph("Continued").baselineY - glyph("Third").baselineY - pitch) < 0.01);
    assert.equal(glyph("Neighbor").baselineY, glyph("First").baselineY);
    assert.equal(glyph("Beside").baselineY, glyph("Second").baselineY);
    assert.ok(glyph("Neighbor").matrix[4] > glyph("First").matrix[4]);
    assert.ok(glyph("Next").baselineY < glyph("Third").baselineY);
    assert.ok(glyph("Body").baselineY < glyph("Next").baselineY);
    assert.equal(glyph("First").fontName, "Helvetica-Bold");
    assert.equal(glyph("Second").fontName, "Helvetica-Oblique");
    assert.equal(glyph("Third").fontName, "Helvetica");
  });

  test(`HTML cell preserves a picture between paragraphs (${route})`, async () => {
    const pixels = Uint8Array.of(255, 0, 0, 255);
    const png = Buffer.from(encodePng({width: 1, height: 1, data: pixels.slice()})).toString("base64");
    const display = await convert(`<table valign="top"><tr><td><p>First</p><img width="40" height="40" src="data:image/png;base64,${png}"><p>Second</p><p>Third</p></td><td>Neighbor</td></tr><tr><td>Next</td></tr></table>`, route);
    const text = display.glyphs.map(glyph => glyph.unicode).join("");
    assert.equal(text, "FirstSecondThirdNeighborNext");
    const glyph = (word: string) => display.glyphs[text.indexOf(word)]!;
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    assert.deepEqual(image.decodedRgba, pixels);
    assert.equal(image.matrix[3], 30);
    assert.ok(glyph("First").baselineY > image.matrix[5] + image.matrix[3]);
    assert.ok(glyph("Second").baselineY < image.matrix[5]);
    assert.ok(glyph("Third").baselineY < glyph("Second").baselineY);
    assert.equal(glyph("Neighbor").baselineY, glyph("First").baselineY);
    assert.ok(glyph("Next").baselineY < glyph("Third").baselineY);
  });
}
