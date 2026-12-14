import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument, type PdfPathSegment} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-italic-emphasis/wasm-metrics.json" with {type: "json"};

import glyphsBefore from "./fixtures/docx-italic-emphasis/glyphs-before.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-italic-emphasis/${name}.docx`, import.meta.url)));
function bounds(segments: readonly PdfPathSegment[]) {
  const xs: number[] = [], ys: number[] = [];
  for (const segment of segments) for (const [key, value] of Object.entries(segment))
    if (typeof value === "number") (key.startsWith("x") ? xs : ys).push(value);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function close(actual: number, expected: number, label: string, tolerance = 0.025) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n").trim();
  assert.equal(text, name.startsWith("script") ? "Before سلام ABC سلام After\nSecond body paragraph." : name.includes("latin") ? "ABC" : "سلام");
  const display = pdf.getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.unicode.trim()).sort((a, b) => b.matrix[5] - a.matrix[5] || a.matrix[4] - b.matrix[4]);
  // Outlines/transforms were recorded before the emphasis fix.
  // Simple body advances use floor(hmtx * 1000 / 2048): 1366 -> 666, 569 -> 277.
  const before = glyphsBefore[name === "inherited" ? "emphasis-transform-arabic-italic" : name === "explicit-false" ? "emphasis-transform-arabic-plain" : name];
  assert.equal(glyphs.length, before.length);
  for (const [i, glyph] of glyphs.entries()) {
    const ink = bounds(glyph.outline!.segments);
    const geometry = [glyph.advanceWidth, ...glyph.matrix.slice(0, 4), ...ink.map((v, k) => v - glyph.matrix[4 + k % 2]!)];
    assert.equal(glyph.unicode, before[i]![0]);
    for (const [k, value] of geometry.entries()) close(value, Number(before[i]![k + 1]), "unchanged glyph geometry", 0.00001);
  }
  const marked = name.startsWith("script") ? glyphs.slice(6, 15) : glyphs;
  const marks = display.paths.map(p => bounds(p.segments)).sort((a, b) => a[0]! - b[0]!);
  assert.equal(marks.length, reference[name].length);
  for (const [i, mark] of marks.entries()) {
    const glyph = marked[i]!;
    const expected = reference[name][i]!;
    // Recorded WASM rectangles are in top-down page coordinates. Compare to
    // glyph origins to exclude unrelated fallback-space positioning differences.
    const relative = [mark[0]! - glyph.matrix[4], glyph.matrix[5] - mark[3]!, mark[2]! - glyph.matrix[4], glyph.matrix[5] - mark[1]!];
    for (let k = 0; k < 4; k++) close(relative[k]!, expected[k]!, `${name}: mark ${i} edge ${k}`, 0.11);
    close(mark[2]! - mark[0]!, expected[2]! - expected[0]!, "dot width");
    close(mark[3]! - mark[1]!, expected[3]! - expected[1]!, "dot height");
    assert.ok(glyph.outline);
  }
  return display;
}

// Actual WASM: @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Recorded, never run in tests.
// Inherited/explicit-false fixtures select the same style as the italic/plain controls.
for (const route of ["command", "file", "async", "sync"] as const) test(`italic Arabic emphasis matches WASM through ${route}`, async () => {
  for (const name of Object.keys(reference) as (keyof typeof reference)[]) {
    const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      appearance(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, name);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
    } finally {await fs.destroy();}
  }
});

for (const failure of ["output limit", "cancel publication"] as const) test(`italic Arabic emphasis preserves storage on ${failure}`, async () => {
  const input = await fixture("emphasis-transform-arabic-italic"), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const controller = new AbortController(), cancelled = new Error("cancel emphasis publication");
    const scratch = new Set<unknown>(); let created = 0, closed = 0;
    const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
      const source = (async function* () {for await (const bytes of chunks) {controller.abort(cancelled); yield bytes;}})();
      return publish(parent, name, source, options);
    };
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    assert.equal(closed, created); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

test("emphasized Arabic retains bounded shaping and cancellation", () => {
  const signal = new AbortController().signal, style = {start: 0, length: 200000, bold: false, italic: false, italicCs: true, emphasis: 1};
  assert.throws(() => docxBidiText("سلام".repeat(16385), [style], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("سلام", Array.from({length: 65537}, () => style), false, signal), /style working limit/);
  assert.throws(() => docxBidiText("سلام", [style], false, AbortSignal.abort()), {name: "AbortError"});
});
