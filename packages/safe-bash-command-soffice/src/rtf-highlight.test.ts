import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

const document = (body: string) => new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}{\colortbl;\red255\green255\blue0;\red0\green255\blue255;\red0\green0\blue0;}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\f0\fs24 \pard ${body}\par}`);

for (const [body, marked] of [
  ["Before Target after", []],
  [String.raw`Before {\highlight1 Target} after`, [["Target", {r: 1, g: 1, b: 0}]]],
  [String.raw`Before {\highlight1 Yellow{\highlight2 Cyan}Restored\highlight0 Reset\highlight2 Again\plain Plain} after`, [["Yellow", {r: 1, g: 1, b: 0}], ["Cyan", {r: 0, g: 1, b: 1}], ["Restored", {r: 1, g: 1, b: 0}], ["Again", {r: 0, g: 1, b: 1}]]],
  [String.raw`Before {\highlight3 Black} after`, [["Black", {r: 0, g: 0, b: 0}]]]
] as const) it(`retains scoped RTF highlighting: ${body}`, async () => {
  const input = document(body), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.rtf", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.rtf"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), input);
  const page = PdfDocument.load(await readFuseFile(fs, "/doc.pdf")).getPage(0).evaluateDisplayList();
  const text = page.glyphs.map(g => g.unicode).join("");
  assert.equal(text, body.includes("Yellow") ? "Before YellowCyanRestoredResetAgainPlain after" : body.includes("Black") ? "Before Black after" : "Before Target after");
  const fills = page.paths.filter(p => p.fillColor);
  assert.equal(fills.length, marked.length);
  for (const glyph of page.glyphs) {
    const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY + glyph.fontSize / 3;
    const index = page.glyphs.indexOf(glyph);
    const expected: readonly [string, {readonly r: number; readonly g: number; readonly b: number}] | undefined = marked.find(([word]) => index >= text.indexOf(word) && index < text.indexOf(word) + word.length);
    const behind = fills.filter(path => path.segments.some(s => s.kind === "rect" && x > s.x && x < s.x + s.width && y > s.y && y < s.y + s.height));
    assert.equal(behind.length, expected ? 1 : 0, `background behind ${glyph.unicode} at ${index}`);
    if (expected) assert.deepEqual(behind[0]!.fillColor, expected[1]);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  if (body === String.raw`Before {\highlight1 Target} after`) {
    // Recorded LibreOffice WASM 24.8.8 background height; horizontal font
    // metric differences are outside the highlighting import behavior.
    const rectangle = fills[0]!.segments.find(s => s.kind === "rect");
    assert.ok(rectangle?.kind === "rect");
    assert.equal(rectangle.height, 13.75);
    assert.equal(792 - rectangle.y - rectangle.height, 72);
  }
  for (const path of fills) {
    const index = page.operations!.findIndex(op => op.kind === "path" && op.value === path);
    assert.ok(page.operations!.slice(index + 1).some(op => op.kind === "glyph"));
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves highlighted RTF and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(String.raw`Before {\highlight2 Target} after`), previous = new TextEncoder().encode("existing PDF");
  await writeFuseFile(fs, "/doc.rtf", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel highlighted PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.rtf"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
