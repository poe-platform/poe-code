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

function assertColors(display: Awaited<ReturnType<typeof convert>>, runs: readonly (readonly [string, readonly number[]])[]) {
  assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, [glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255))]),
    runs.flatMap(([text, color]) => Array.from(text, character => [character, color])));
}

// Recorded LibreOffice WASM output paints only Target red, in both containers.
for (const route of ["command", "file"] as const) {
  for (const cell of [false, true]) for (const colored of [false, true]) {
    test(`HTML PDF scopes red text in ${cell ? "cell" : "body"}, colored=${colored} (${route})`, async () => {
      const paragraph = `<p style="font-family:Arial;font-size:12pt;margin:0">Before ${colored ? '<span style="color:#ff0000">Target</span>' : "Target"} After</p>`;
      const display = await convert(cell ? `<table><tr><td>${paragraph}</td></tr></table>` : paragraph, route);
      assertColors(display, [["Before ", [0, 0, 0]], ["Target", colored ? [255, 0, 0] : [0, 0, 0]], [" After", [0, 0, 0]]]);
    });
  }

  test(`HTML cell colors preserve inheritance, nested resets, whitespace and cell boundaries (${route})`, async () => {
    const display = await convert('<table style="color:#ff0000"><tr><td><p> \tRed <span> R&amp;D </span>' +
      '<span style="color:#0000ff"> Blue<span style="color:#000000">Black</span>Blue</span> Red </p></td>' +
      '<td style="color:#00ff00">Green<span style="color:invalid">Inherited</span></td></tr>' +
      '<tr><td>Red</td><td style="color:#000000">Black</td></tr></table><table><tr><td>Plain</td></tr></table><p>Body</p>', route);
    assertColors(display, [["Red R&D ", [255, 0, 0]], ["Blue", [0, 0, 255]], ["Black", [0, 0, 0]],
      ["Blue", [0, 0, 255]], [" Red", [255, 0, 0]], ["GreenInherited", [0, 255, 0]],
      ["Red", [255, 0, 0]], ["BlackPlainBody", [0, 0, 0]]]);
  });

  test(`HTML image-cell paragraphs preserve their color ranges (${route})`, async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAV0lEQVR4nO3YwQ0AMAjDQNL9d6ZjRDK+BSKLH9npSGn4dWZ7DKYzmM5gOoPpDKYzmM5gOoPpDKbLTOe5tJvK7rkLG0xnMJ3BdAbTGUxnMJ3BdAbTGUz3AQ05BUysAyVDAAAAAElFTkSuQmCC";
    const display = await convert('<table><tr><td><p>Before <b style="color:#ff0000">Target</b></p>' +
      `<img width="80" height="40" src="data:image/png;base64,${png}">` +
      '<p><span style="color:#0000ff">Blue</span> After</p></td><td>Plain</td></tr></table>', route);
    assert.equal(display.images.length, 1);
    assertColors(display, [["Before ", [0, 0, 0]], ["Target", [255, 0, 0]], ["Blue", [0, 0, 255]], [" AfterPlain", [0, 0, 0]]]);
    assert.ok(display.glyphs.slice(7, 13).every(glyph => glyph.fontName?.includes("Bold")));
    const picture = display.images[0]!;
    assert.ok(display.glyphs[0]!.baselineY > picture.matrix[5] + picture.matrix[3]);
    assert.ok(display.glyphs[13]!.baselineY < picture.matrix[5]);
  });
}
