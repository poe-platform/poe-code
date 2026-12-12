import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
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

// The recorded LibreOffice WASM control selects a bold face only for Target.
// Cell font sizes are a separate behavior; these checks concern weight alone.
for (const route of ["command", "file"] as const) {
  for (const [target, bold] of [
    ["Target", false],
    ["<b>Target</b>", true],
    ["<strong>Target</strong>", true],
    ['<span style="font-weight:bold">Target</span>', true],
    ['<b style="font-weight:normal">Target</b>', false],
    ['<strong style="font-weight:normal!important;font-weight:bold">Target</strong>', false]
  ] as const) test(`HTML cell PDF preserves ${target} (${route})`, async () => {
    const display = await convert(`<table><tr><td><p style="font-family:Arial;font-size:12pt;margin:0">Before ${target} After</p></td></tr></table>`, route);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before Target After");
    assert.deepEqual(display.glyphs.map(glyph => glyph.fontName), Array.from("Before Target After", (_, index) =>
      bold && index >= 7 && index < 13 ? "LiberationSans-Bold" : "LiberationSans"));
  });

  test(`HTML cell bold ranges survive whitespace, resets, cells and rows (${route})`, async () => {
    const display = await convert(`<table><tr><td><p> \tBefore <b> <strong>Target</strong> </b> After </p></td><td style="font-weight:bold">Bold<span style="font-weight:normal">Plain<b>Bold</b>Plain</span>Bold</td></tr><tr><td>Regular</td><td> <strong>Bold</strong> Plain </td></tr></table><p style="font-family:Arial">Body</p>`, route);
    const runs = [["Before ", false], ["Target ", true], ["After", false], ["Bold", true], ["Plain", false],
      ["Bold", true], ["Plain", false], ["Bold", true], ["Regular", false], ["Bold", true], [" PlainBody", false]] as const;
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontName?.includes("Bold")]),
      runs.flatMap(([text, bold]) => Array.from(text, character => [character, bold])));
  });

  test(`HTML image-cell paragraphs retain their own bold ranges (${route})`, async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAV0lEQVR4nO3YwQ0AMAjDQNL9d6ZjRDK+BSKLH9npSGn4dWZ7DKYzmM5gOoPpDKYzmM5gOoPpDKbLTOe5tJvK7rkLG0xnMJ3BdAbTGUxnMJ3BdAbTGUz3AQ05BUysAyVDAAAAAElFTkSuQmCC";
    const image = `<img width="80" height="40" src="data:image/png;base64,${png}">`;
    const display = await convert(`<table><tr><td><p>Before <b>Target</b></p>${image}<p><strong>Bold</strong> After</p></td><td>Plain</td></tr></table>`, route);
    assert.equal(display.images.length, 1);
    const runs = [["Before ", false], ["TargetBold", true], [" AfterPlain", false]] as const;
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontName?.includes("Bold")]),
      runs.flatMap(([text, bold]) => Array.from(text, character => [character, bold])));
    const picture = display.images[0]!;
    assert.ok(display.glyphs[0]!.baselineY > picture.matrix[5] + picture.matrix[3]);
    assert.ok(display.glyphs[13]!.baselineY < picture.matrix[5]);
  });
}
