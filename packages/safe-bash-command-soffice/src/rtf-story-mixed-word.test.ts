import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";

const words = {plain: "ABCDEF", group: "AB{CDEF}", color: String.raw`AB{\cf1 CDEF}`,
  bold: String.raw`AB{\b CDEF}`, size: String.raw`AB{\fs36 CDEF}`};
function source(kind: string, width: number, word: string, repeated = false) {
  const paragraph = `\\pard\\f0\\fs24 HHHH ${word}\\par`;
  return new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Courier New;}}{\colortbl;\red0\green0\blue255;}\dntblnsbdb\paperw12240\paperh15840\margl1440`
    + `\\margr${12240 - 1440 - width * 20}\\margt1440\\margb1440\\headery720\\footery720 `
    + (kind === "body" ? paragraph : `{\\${kind} ${paragraph}}\\pard\\f0\\fs24 Body\\par${repeated ? "\\page Next\\par" : ""}`) + "}");
}
async function convert(input: Uint8Array, failure?: "cancellation" | "output limit") {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const controller = new AbortController();
    let diagnostic = "";
    const execute = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() { if (failure === "cancellation") controller.abort(); }},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else assert.equal((await execute()).exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (failure) { assert.deepEqual(output, previous); return; }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0 / converter 2.7.2: all 30 controls
// keep ABCDEF together. Compare line membership independently of baseline pitch.
for (const kind of ["body", "header", "footer"]) for (const width of [65, 120])
for (const [format, word] of Object.entries(words)) it(`keeps ${format} word together in ${width}pt ${kind}`, async () => {
  const pdf = (await convert(source(kind, width, word)))!;
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
  const rows = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join("").trimEnd());
  assert.deepEqual(rows, width === 65 ? ["HHHH", "ABCDEF"] : ["HHHH ABCDEF"]);
  for (const glyph of glyphs) {
    const styled = "CDEF".includes(glyph.unicode);
    assert.equal(glyph.fontSize, format === "size" && styled ? 18 : 12);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, Number(format === "color" && styled)]);
    assert.equal(glyph.fontName.includes("Bold"), format === "bold" && styled);
  }
});

for (const kind of ["header", "footer"]) it(`repeats a wrapped ${kind} and retains style resets`, async () => {
  const pdf = (await convert(source(kind, 65, String.raw`AB{\cf1 C{\b\fs36 D}}EF`, true)))!;
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs.filter(g => kind === "body" || (kind === "header" ? g.baselineY > 720 : g.baselineY < 72));
    assert.equal(glyphs.filter(g => g.unicode !== " ").map(g => g.unicode).join(""), "HHHHABCDEF");
    const word = glyphs.filter(g => "ABCDEF".includes(g.unicode));
    assert.equal(new Set(word.map(g => g.baselineY)).size, 1);
    for (const glyph of word) {
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, Number("CD".includes(glyph.unicode))]);
      assert.equal(glyph.fontName.includes("Bold"), glyph.unicode === "D");
      assert.equal(glyph.fontSize, glyph.unicode === "D" ? 18 : 12);
    }
  }
});

for (const failure of ["cancellation", "output limit"] as const) it(`mixed-word wrapping preserves atomic output on ${failure}`, async () => {
  await convert(source("header", 65, words.color), failure);
});

it("splits genuinely overlong mixed words and bounds retained story height", () => {
  const lines = new DocxStoryLines(65, 100), style = {size: 12, fontFamily: "Courier" as const};
  lines.add("HHHH AB", style); lines.add("CDEFGHIJKLMNOP", {...style, bold: true}); lines.endLine();
  assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("").trimEnd()), ["HHHH", "ABCDEFGHI", "JKLMNOP"]);
  const bounded = new DocxStoryLines(65, 20);
  bounded.add("HHHH AB", style);
  assert.throws(() => bounded.add("CDEF", {...style, bold: true}), /does not fit/);
});

for (const alignment of ["left", "center", "right", "both"] as const)
it(`retains mixed-word advances and indentation with ${alignment} alignment`, () => {
  const lines = new DocxStoryLines(85, 100), style = {size: 12, fontFamily: "Courier" as const};
  lines.alignment = alignment; lines.setIndent({left: 10, right: 10, firstLine: 5});
  lines.add("HHHH AB", style); lines.add("CD", {...style, size: 18, color: "0000FF"}); lines.add("EF", style); lines.endLine();
  assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")), ["HHHH", "ABCDEF"]);
  const word = lines.lines[1]!.runs;
  assert.ok(Math.abs(word[1]!.x - word[0]!.x - 14.4) < 0.001);
  assert.ok(Math.abs(word[2]!.x - word[1]!.x - 21.6) < 0.001);
  assert.ok(word[0]!.x >= 10);
});
