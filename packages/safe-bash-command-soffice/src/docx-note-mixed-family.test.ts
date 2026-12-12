import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0),
// measured from the top of the 792pt page. No reference process runs in tests.
// Both the separator and glyph baselines come from the recorded reference.
const cases = [
  ["note-family-footnote-arial-same-with-marker", [659.9, 675.75, 691.6, 717.45], [90.0, 643.1, 234.0, 643.6]],
  ["note-family-footnote-arial-from-arial-with-marker", [659.9, 675.75, 691.6, 717.45], [90.0, 643.1, 234.0, 643.6]],
  ["note-family-footnote-arial-to-arial-with-marker", [659.9, 675.75, 691.6, 717.45], [90.0, 643.1, 234.0, 643.6]],
  ["note-family-footnote-courier-same-with-marker", [659.4, 675.0, 690.6, 717.45], [90.0, 642.6, 234.0, 643.1]],
  ["note-family-footnote-courier-from-arial-with-marker", [660.45, 675.0, 690.6, 717.45], [90.0, 643.65, 234.0, 644.15]],
  ["note-family-footnote-courier-to-arial-with-marker", [658.85, 675.75, 691.6, 717.45], [90.0, 642.05, 234.0, 642.55]],
  ["note-family-footnote-times-same-with-marker", [659.85, 675.7, 691.55, 717.45], [90.0, 643.05, 234.0, 643.55]],
  ["note-family-footnote-times-from-arial-with-marker", [659.9, 675.7, 691.55, 717.45], [90.0, 643.1, 234.0, 643.6]],
  ["note-family-footnote-times-to-arial-with-marker", [659.85, 675.75, 691.6, 717.45], [90.0, 643.05, 234.0, 643.55]],
  ["note-family-endnote-arial-same-with-marker", [136.7, 152.55, 168.4, 194.25], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-arial-from-arial-with-marker", [136.7, 152.55, 168.4, 194.25], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-arial-to-arial-with-marker", [136.7, 152.55, 168.4, 194.25], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-courier-same-with-marker", [136.7, 152.3, 167.9, 194.75], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-courier-from-arial-with-marker", [136.7, 151.25, 166.85, 193.7], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-courier-to-arial-with-marker", [136.7, 153.6, 169.45, 195.3], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-times-same-with-marker", [136.7, 152.55, 168.4, 194.3], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-times-from-arial-with-marker", [136.7, 152.5, 168.35, 194.25], [90.0, 119.9, 234.0, 120.4]],
  ["note-family-endnote-times-to-arial-with-marker", [136.7, 152.6, 168.45, 194.3], [90.0, 119.9, 234.0, 120.4]]
] as const;
for (const mode of ["command", "sync"] as const) for (const [name, expected, rectangle] of cases)
  it(`retains mixed-family note line boxes: ${name} (${mode})`, async t => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-mixed-family/${name}.docx`, import.meta.url)));
    const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    const rule = display.paths.find(path => path.fillColor && path.strokeColor)!;
    assert.ok(rule, "note separator");
    assert.deepEqual(rule.fillColor, {r: 0, g: 0, b: 0});
    assert.deepEqual(rule.strokeColor, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(rule.strokeWidth - 0.1) < 0.001);
    const rect = rule.segments.find(segment => segment.kind === "rect")!;
    assert.ok(rect && rect.kind === "rect");
    const actual = [rect.x, 792 - rect.y - rect.height, rect.x + rect.width, 792 - rect.y];
    actual.forEach((value, index) => assert.ok(Math.abs(value - rectangle[index]!) < 0.025,
      `separator ${index}: expected ${rectangle[index]}, got ${value}`));
    const glyphs = display.glyphs, text = glyphs.map(g => g.unicode).join("");
    assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    const start = text.indexOf("FIRST");
    assert.ok(start > 0, text);
    const label = name.includes("footnote") ? "1" : "i";
    assert.equal(text, `Before ${label}after.Second body paragraph.${label}FIRSTSECONDTHIRDSecond paragraph`);
    const family = name.includes("courier") ? "LiberationMono" : name.includes("times") ? "LiberationSerif" : "LiberationSans";
    const firstFont = name.includes("from-arial") ? "LiberationSans" : family;
    const laterFont = name.includes("to-arial") ? "LiberationSans" : family;
    assert.deepEqual(glyphs.slice(start - 1).map(glyph => [glyph.fontName, glyph.fontSize]),
      [[label, "LiberationSans"], ["FIRST", firstFont], ["SECONDTHIRD", laterFont], ["Second paragraph", "LiberationSans"]]
        .flatMap(([text, font]) => Array.from(text!, () => [font, 12])));
    assert.equal(glyphs[start - 1]!.baselineY, glyphs[start]!.baselineY, "label shares the first baseline");
    const baselines = [...new Set(glyphs.slice(start).map(g => 792 - g.baselineY))];
    assert.equal(baselines.length, expected.length);
    for (const [index, baseline] of baselines.entries())
      assert.ok(Math.abs(baseline - expected[index]!) <= 0.051, `line ${index}: expected ${expected[index]}, got ${baseline}`);
    assert.ok(Math.abs(792 - glyphs[0]!.baselineY - 83.25) <= 0.1);
    assert.ok(Math.abs(792 - glyphs[text.indexOf("Second")]!.baselineY - 109.1) <= 0.1);
  });
