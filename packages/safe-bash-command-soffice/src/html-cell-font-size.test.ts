import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

async function convert(body: string, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", source);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter@2.7.2 WASM controls preserve
// 12pt paragraphs and 24pt Target spans identically in body and table cells.
for (const route of ["command", "file"] as const) {
  // Recorded WASM controls render all four inputs at 12pt, including plain cells.
  for (const [name, body] of [
    ["body", '<p style="font-family:Arial;margin:0">Default</p>'],
    ["Arial cell", '<table><tr><td style="font-family:Arial">Default</td></tr></table>'],
    ["explicit cell", '<table><tr><td style="font-family:Arial;font-size:12pt">Default</td></tr></table>'],
    ["plain cell", '<table><tr><td>Default</td></tr></table>'],
  ] as const) test(`HTML ${name} uses recorded Writer default size (${route})`, async () => {
    const display = await convert(body, route);
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontSize]),
      Array.from("Default", character => [character, 12]));
  });

  for (const mixed of [false, true]) test(`HTML cell retains recorded WASM ${mixed ? "12/24/12pt" : "12pt"} sizes (${route})`, async () => {
    const paragraph = `<p style="font-family:Arial;font-size:12pt;margin:0">Before ${mixed ? '<span style="font-size:24pt">Target</span>' : "Target"} After</p>`;
    for (const body of [paragraph, `<table><tr><td>${paragraph}</td></tr></table>`]) {
      const display = await convert(body, route);
      assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontSize]),
        Array.from("Before Target After", (character, index) => [character, mixed && index >= 7 && index < 13 ? 24 : 12]));
    }
  });

  test(`HTML cell sizes survive whitespace, nested smaller spans and resets (${route})`, async () => {
    const display = await convert('<div style="font-size:12pt"><table><tr><td> \tBefore <span style="font-size:24pt">Large<span style="font-size:8pt!important;font-size:18pt">é&amp;<b>B</b><span style="font-size:12pt">Reset</span>Small</span>Large</span> After </td></tr><tr><td>Inherited</td></tr></table></div><table><tr><td>CellDefault</td></tr></table><p>BodyDefault</p>', route);
    const runs = [["Before ", 12], ["Large", 24], ["é&B", 8], ["Reset", 12], ["Small", 8], ["Large", 24],
      [" AfterInherited", 12], ["CellDefault", 12], ["BodyDefault", 12]] as const;
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontSize]),
      runs.flatMap(([text, size]) => Array.from(text, character => [character, size])));
    assert.ok(display.glyphs.find(glyph => glyph.unicode === "B" && glyph.fontSize === 8)?.fontName?.includes("Bold"));
  });

  test(`HTML mixed-size cells wrap and grow rows without overlap (${route})`, async () => {
    const words = Array<string>(16).fill("WW").join(" ");
    const display = await convert(`<table><tr><td style="font-size:12pt">Before <span style="font-size:24pt">${words}</span> After</td><td>Adjacent</td></tr><tr><td>Next</td></tr></table>`, route);
    const glyphs = display.glyphs, end = glyphs.length - "AdjacentNext".length;
    const cell = glyphs.slice(0, end), lines = [...new Set(cell.map(glyph => glyph.baselineY))];
    assert.equal(cell.map(glyph => glyph.unicode).join("").split(" ").join(""), `Before${words.split(" ").join("")}After`);
    assert.ok(cell.some(glyph => glyph.fontSize === 24));
    assert.ok(lines.length > 1);
    for (let index = 1; index < lines.length; index++) {
      const above = cell.filter(glyph => glyph.baselineY === lines[index - 1]);
      const below = cell.filter(glyph => glyph.baselineY === lines[index]);
      assert.ok(Math.min(...above.map(glyph => glyph.bbox[1])) > Math.max(...below.map(glyph => glyph.bbox[3])));
    }
    assert.ok(cell.every(glyph => glyph.bbox[0] >= cell[0]!.matrix[4] && glyph.bbox[2] < glyphs[end]!.matrix[4]),
      "wrapped text stays in its column");
    assert.equal(glyphs.slice(end).map(glyph => glyph.unicode).join(""), "AdjacentNext");
    assert.ok(glyphs.slice(end).every(glyph => glyph.fontSize === 12));
    assert.ok(Math.min(...cell.map(glyph => glyph.bbox[1])) > Math.max(...glyphs.slice(-4).map(glyph => glyph.bbox[3])));
  });

  test(`HTML cell defaults preserve wrapping and adjacent cells (${route})`, async () => {
    const body = `<table width="200"><tr><td>Before ${"word ".repeat(12)}<br>After</td><td>Adjacent</td></tr><tr><td>Next</td></tr></table>`;
    const implicit = await convert(body, route);
    const explicit = await convert(`<div style="font-size:12pt">${body}</div>`, route);
    assert.deepEqual(implicit.glyphs.map(glyph => [glyph.unicode, glyph.fontSize, glyph.matrix, glyph.bbox]),
      explicit.glyphs.map(glyph => [glyph.unicode, glyph.fontSize, glyph.matrix, glyph.bbox]));
    assert.ok(implicit.glyphs.every(glyph => glyph.fontSize === 12));
    assert.ok(new Set(implicit.glyphs.map(glyph => glyph.baselineY)).size > 3);
    assert.equal(implicit.glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""),
      `Before${"word".repeat(12)}AfterAdjacentNext`);
  });

  test(`HTML ancestor, cell and span sizes override the default without leaking (${route})`, async () => {
    const display = await convert('<div style="font-size:24pt"><table><tr><td>A<span style="font-size:8pt">B</span>C</td><td style="font-size:8pt">D<span style="font-size:24pt">E</span>F</td><td>G</td></tr></table></div><table><tr><td>H<span style="font-size:24pt">I</span>J</td><td>K</td></tr></table>', route);
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.fontSize]),
      Array.from("ABCDEFGHIJK", (character, index) => [character, [24, 8, 24, 8, 24, 8, 24, 12, 24, 12, 12][index]]));
  });

  test(`HTML sized cell paragraphs keep images between wrapped text (${route})`, async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAV0lEQVR4nO3YwQ0AMAjDQNL9d6ZjRDK+BSKLH9npSGn4dWZ7DKYzmM5gOoPpDKYzmM5gOoPpDKbLTOe5tJvK7rkLG0xnMJ3BdAbTGUxnMJ3BdAbTGUz3AQ05BUysAyVDAAAAAElFTkSuQmCC";
    const display = await convert(`<table><tr><td style="font-size:24pt"><p>${"Before ".repeat(12)}</p><img width="80" height="40" src="data:image/png;base64,${png}"><p><span style="font-size:8pt">Small</span> After</p></td><td>Adjacent</td></tr><tr><td>Next</td></tr></table>`, route);
    assert.equal(display.images.length, 1);
    const picture = display.images[0]!, before = display.glyphs.filter(glyph => glyph.unicode === "B");
    assert.equal(before.length, 12);
    assert.ok(before.every(glyph => glyph.fontSize === 24 && glyph.bbox[1] > picture.matrix[5] + picture.matrix[3]));
    const small = display.glyphs.findIndex(glyph => glyph.unicode === "S");
    assert.deepEqual(display.glyphs.slice(small, small + 11).map(glyph => [glyph.unicode, glyph.fontSize]),
      Array.from("Small After", (character, index) => [character, index < 5 ? 8 : 24]));
    assert.ok(display.glyphs.slice(small, small + 11).every(glyph => glyph.bbox[3] < picture.matrix[5]));
    assert.ok(display.glyphs.at(-1)!.bbox[3] < Math.min(...display.glyphs.slice(small, small + 11).map(glyph => glyph.bbox[1])));
  });
}

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`sized HTML cells preserve input and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = new TextEncoder().encode('<table><tr><td style="font-size:12pt">Before <span style="font-size:24pt">Target</span> After</td></tr></table>');
  const previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.html", source); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort();}}, stderr: {async write() {}}
    }), failure === "cancellation" ? {name: "AbortError"} : /limit exceeded/i);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
