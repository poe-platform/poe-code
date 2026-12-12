import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseHtmlBlocks } from "./html.js";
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

// Recorded LibreOffice WASM controls retain cell breaks and keep spaces on one line.
for (const route of ["command", "file"] as const) {
  for (const [content, lines] of [
    ["First<br>Second", ["First", "Second"]],
    ["First<br><br>Second", ["First", "", "Second"]],
    ["First Second", ["First Second"]],
    ["Before <b>First</b> <br> <i>Second</i> After", ["Before First", "Second After"]]
  ] as const) test(`HTML cell keeps ${content} line layout (${route})`, async () => {
    const display = await convert(`<table valign="top" style="font-size:12pt"><tr><td><p>${content}</p></td><td>Neighbor</td></tr><tr><td>Next</td></tr></table><p>Body</p>`, route);
    const cellText = lines.join("");
    const glyphs = display.glyphs.slice(0, cellText.length);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), cellText);
    let offset = 0;
    const top = glyphs[0]!.baselineY;
    for (const [index, line] of lines.entries()) {
      for (const glyph of glyphs.slice(offset, offset + line.length)) assert.ok(Math.abs(glyph.baselineY - (top - index * 13.8)) < 0.01);
      offset += line.length;
    }
    assert.equal(display.glyphs.slice(cellText.length).map(glyph => glyph.unicode).join(""), "NeighborNextBody");
    assert.equal(display.glyphs[cellText.length]!.baselineY, top);
    assert.ok(display.glyphs[cellText.length + 8]!.baselineY < glyphs.at(-1)!.baselineY);
    if (content.includes("<b>")) {
      assert.ok(glyphs.slice(7, 12).every(glyph => glyph.fontName === "Helvetica-Bold"));
      assert.ok(glyphs.slice(12, 18).every(glyph => glyph.fontName === "Helvetica-Oblique"));
    }
  });
}

test("HTML cell breaks stay within one paragraph and retain edge breaks", () => {
  const [table] = parseHtmlBlocks("<table><tr><td><p> <br>First<br><br>Second<br> </p></td></tr></table>");
  assert.equal(table!.rows![0]![0], "\nFirst\n\nSecond\n");
  assert.equal(table!.cellParagraphs![0]![0]!.length, 1);
  assert.equal(table!.cellParagraphs![0]![0]![0]!.text, "\nFirst\n\nSecond\n");
});
