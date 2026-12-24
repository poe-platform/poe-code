import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import samples from "./fixtures/html-quote-right.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts. Right
// margins come from effective ODT style chains (rounded to twips).
// PDF x offsets use Before as the origin; allow one twip of glyph rounding.
// Legacy align attributes are checked only for their effective margins.
for (const sample of samples) test(`HTML quotation effective right margin: ${sample.name}`, () => {
  assert.equal(createHash("sha256").update(sample.html).digest("hex"), sample.inputSha256);
  assert.deepEqual(parseHtmlBlocks(sample.html).map(block => block.indent?.right ?? 0), sample.right);
});

function checkPdf(bytes: Uint8Array, sample: typeof samples[number]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
  assert.deepEqual(lines.map(line => line.map(glyph => glyph.unicode).join("").trimEnd()), sample.lines!.map(line => line.trimEnd()));
  if (sample.x) {
    const origin = lines[0]![0]!.matrix[4];
    for (const [index, expected] of sample.x.entries()) assert.ok(Math.abs(lines[index + 1]![0]!.matrix[4] - origin - expected) < 0.06,
      `${sample.name}: ${sample.lines![index + 1]} x offset ${lines[index + 1]![0]!.matrix[4] - origin}, expected ${expected}`);
  }
}

for (const sample of samples.filter(sample => sample.lines)) test(`HTML quotation PDF through public command: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(sample.html);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    checkPdf(await readFuseFile(fs, "/output/input.pdf"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt"]) test(`HTML quotation right context survives ${format.toUpperCase()} reread`, async () => {
  const sample = samples.find(sample => sample.name === "right-nested-right")!;
  // Editable exports have different page geometry; compare the same text
  // with and without the quotation containers on each export route.
  const positions: number[][] = [];
  for (const html of [sample.html.replaceAll("<blockquote>", "").replaceAll("</blockquote>", ""), sample.html]) {
    const files = new Map([["/input.html", new TextEncoder().encode(html)]]);
    const converted = await runSofficeCli(["--convert-to", format, "/input.html"], files);
    assert.equal(converted.exitCode, 0, converted.stderr);
    const reread = await runSofficeCli(["--convert-to", "pdf", `/input.${format}`], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
    assert.deepEqual(lines.map(line => line.map(glyph => glyph.unicode).join("")), sample.lines);
    positions.push(lines.map(line => line[0]!.matrix[4]));
  }
  for (const [index, right] of sample.right.entries()) assert.ok(Math.abs(positions[0]![index]! - positions[1]![index]! - right) < 0.02);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) test(`HTML quotation PDF stays atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(samples.find(sample => sample.name === "right-nested-right")!.html);
  const previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel quotation PDF");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
