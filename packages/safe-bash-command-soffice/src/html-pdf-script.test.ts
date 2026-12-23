import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-pdf-script-cases.json" with {type: "json"};

// Recorded direct HTML -> PDF metrics from @matbee/libreoffice-converter 2.7.2
// WASM with pinned fonts. Sizes and baseline deltas are in points, rounded to
// hundredths; these are HTML's 80% metrics, not DOCX's automatic script sizing.
for (const sample of cases) test(`HTML PDF retains recorded script metrics: ${sample.name}`, async t => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  await writeFuseFile(fs, "/input.html", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(glyph => ({text: glyph.unicode, size: Math.round(glyph.fontSize * 100) / 100,
    rise: Math.round((glyph.baselineY - glyphs[0]!.baselineY) * 100) / 100})),
  sample.runs.flatMap(run => Array.from(run.text, text => ({text, size: run.size, rise: run.rise}))));
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
});

test("cell normalization keeps adjacent script directions and restores surrounding styles", () => {
  const [block] = parseHtmlBlocks('<table><tr><td style="color:#f00">  Before <sup> Tar<span> &amp; </span></sup><sub> get </sub> After.</td><td>Plain</td></tr></table>');
  assert.deepEqual(block!.rows, [["Before Tar & get After.", "Plain"]]);
  const expected = [["Before ", 12, 0], ["Tar & ", 9.6, 4.55], ["get ", 9.6, -1.1], ["After.", 12, 0]];
  assert.deepEqual(block!.cellStyles![0]![0]!.map(style => [block!.rows![0]![0]!.slice(style.start, style.end), style.size, style.baselineRise ?? 0]), expected);
  const paragraph = block!.cellParagraphs![0]![0]![0]!;
  assert.deepEqual(paragraph.styles!.map(style => [paragraph.text!.slice(style.start, style.end), style.size, style.baselineRise ?? 0]), expected);
  assert.ok(paragraph.styles!.every(style => style.color === "ff0000"));
  assert.deepEqual(block!.cellStyles![0]![1]!.map(style => [style.size, style.baselineRise ?? 0]), [[12, 0]]);
});

test("synchronous PDF keeps adjacent cell scripts on opposite sides of the baseline", () => {
  const files = new Map([["/input.html", new TextEncoder().encode('<table><tr><td>A<sup>B</sup><sub>C</sub>D</td></tr></table>')]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontSize, Math.round((glyph.baselineY - glyphs[0]!.baselineY) * 100) / 100]),
    [["A", 12, 0], ["B", 9.6, 4.55], ["C", 9.6, -1.1], ["D", 12, 0]]);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`cell script PDF remains atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel cell script PDF");
  t.after(() => fs.destroy());
  const input = new TextEncoder().encode(cases.find(sample => sample.name === "super-cell")!.html), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.html", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  const entries = await readFuseDirectory(fs, "/");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal, stdin: toByteSource(""),
    stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
  error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual(await readFuseDirectory(fs, "/"), entries);
});
