import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0),
// measured from the top of the 792pt page. No reference process runs in tests.
const cases = [
  ["note-mixed-size-footnote-paragraphs-12-24", [677.8, 714.95], [90.0, 661.0, 234.0, 661.5]],
  ["note-mixed-size-footnote-paragraphs-24-12", [687.05, 717.45], [90.0, 658.95, 234.0, 659.45]],
  ["note-mixed-size-footnote-paragraphs-12-12", [691.6, 717.45], [90.0, 674.8, 234.0, 675.3]],
  ["note-mixed-size-footnote-break-8-12", [701.6, 717.45], [90.0, 684.8, 234.0, 685.3]],
  ["note-mixed-size-footnote-break-12-8", [706.9, 718.3], [90.0, 690.1, 234.0, 690.6]],
  ["note-mixed-size-footnote-break-12-24", [685.75, 714.95], [90.0, 668.95, 234.0, 669.45]],
  ["note-mixed-size-footnote-break-24-12", [699.1, 717.45], [90.0, 671.0, 234.0, 671.5]],
  ["note-mixed-size-endnote-paragraphs-12-24", [136.7, 173.85], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-size-endnote-paragraphs-24-12", [148.0, 178.4], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-size-endnote-paragraphs-12-12", [136.7, 162.55], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-size-endnote-break-8-12", [136.7, 152.55], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-size-endnote-break-12-8", [136.7, 148.1], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-size-endnote-break-12-24", [136.7, 165.9], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-size-endnote-break-24-12", [148.0, 166.35], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-leading-footnote-12-24-240", [689.85, 714.95], [90.0, 673.05, 234.0, 673.55]],
  ["note-mixed-leading-footnote-12-24-360", [676.05, 714.95], [90.0, 659.25, 234.0, 659.75]],
  ["note-mixed-leading-footnote-24-12-240", [701.15, 717.45], [90.0, 673.05, 234.0, 673.55]],
  ["note-mixed-leading-footnote-24-12-360", [694.25, 717.45], [90.0, 666.15, 234.0, 666.65]],
  ["note-mixed-leading-endnote-12-24-240", [136.7, 161.8], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-leading-endnote-12-24-360", [136.7, 175.6], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-leading-endnote-24-12-240", [148.0, 164.3], [90.0, 119.9, 234.0, 120.4]],
  ["note-mixed-leading-endnote-24-12-360", [148.0, 171.2], [90.0, 119.9, 234.0, 120.4]]
] as const;
// Preserve every recorded separator/baseline, with sync controls for each layout mechanism.
for (const mode of ["command", "sync"] as const) for (const [name, expected, rectangle] of cases.filter(([name]) => mode === "command" || [
  "note-mixed-size-footnote-paragraphs-12-24", "note-mixed-size-endnote-paragraphs-24-12",
  "note-mixed-size-footnote-break-8-12", "note-mixed-size-endnote-break-12-8",
  "note-mixed-leading-footnote-24-12-240", "note-mixed-leading-endnote-12-24-360"
].includes(name)))
  it(`retains note font metrics and paragraph spacing: ${name} (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-mixed-leading/${name}.docx`, import.meta.url)));
    const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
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
    assert.ok(Math.abs(rule.strokeWidth - 0.1) < 0.001);
    const rect = rule.segments.find(segment => segment.kind === "rect")!;
    assert.ok(rect && rect.kind === "rect");
    const actual = [rect.x, 792 - rect.y - rect.height, rect.x + rect.width, 792 - rect.y];
    actual.forEach((value, index) => assert.ok(Math.abs(value - rectangle[index]!) < 0.06,
      `separator ${index}: expected ${rectangle[index]}, got ${value}`));
    const glyphs = display.glyphs, text = glyphs.map(g => g.unicode).join("");
    const start = text.indexOf("FIRST");
    assert.ok(start > 0, text);
    const label = name.includes("footnote") ? "1" : "i";
    assert.equal(text, `Before ${label}after.Second body paragraph.${label}FIRSTSECOND`);
    const baselines = [...new Set(glyphs.slice(start).map(g => 792 - g.baselineY))];
    assert.equal(baselines.length, expected.length);
    for (const [index, baseline] of baselines.entries())
      assert.ok(Math.abs(baseline - expected[index]!) <= 0.1, `line ${index}: expected ${expected[index]}, got ${baseline}`);
    assert.ok(Math.abs(792 - glyphs[0]!.baselineY - 83.25) <= 0.1);
    assert.ok(Math.abs(792 - glyphs[text.indexOf("Second")]!.baselineY - 109.1) <= 0.1);
  });
