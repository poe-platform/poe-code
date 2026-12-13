import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {CosByteLexer, dictGet, parseContentOperators, PdfDocument, type PdfPathSegment} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-arabic-emphasis/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-emphasis/${name}.docx`, import.meta.url)));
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
  const streams = [pdf.getPage(0).getRawContentStream()];
  for (const {value} of pdf.cos.objects.values()) {
    if (value.kind !== "stream") continue;
    const subtype = dictGet(value.dict, "Subtype");
    if (subtype?.kind === "name" && subtype.decoded === "Form") streams.push(pdf.cos.decodeStream(value));
  }
  for (const bytes of streams) {
    const lexer = new CosByteLexer(bytes), operators: string[] = [];
    let textDepth = 0;
    for (let token = lexer.nextToken(); token; token = lexer.nextToken()) {
      if (token.kind !== "keyword") continue;
      operators.push(token.value);
      if (token.value === "BT") {assert.equal(textDepth, 0); textDepth++;}
      if (token.value === "ET") {assert.equal(textDepth, 1); textDepth--;}
      if (["m", "l", "c", "h", "f", "f*"].includes(token.value)) assert.equal(textDepth, 0, "marks paint outside text objects");
    }
    assert.equal(textDepth, 0);
    assert.deepEqual(operators, [...parseContentOperators(bytes)].map(op => op.operator), "legal PDF token boundaries");
  }
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
  assert.equal(text.trim(), `Before ${name === "latin" ? "ABCD ABC ABCD" : "سلام ABC سلام"} After\nSecond body paragraph.`);
  const display = pdf.getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.unicode.trim()).sort((a, b) => b.matrix[5] - a.matrix[5] || a.matrix[4] - b.matrix[4]);
  assert.equal(glyphs.length, reference[name].glyphs.length);
  assert.ok(glyphs.every(g => g.outline && g.fontSize === 12));
  const marks = display.paths.map(p => bounds(p.segments)).sort((a, b) => a[0]! - b[0]!);
  assert.equal(marks.length, reference[name].marks.length, `${name}: one mark per shaped glyph, none on spaces or resets`);
  const marked = glyphs.slice(6, name === "latin" ? 17 : 15);
  for (const [i, mark] of marks.entries()) {
    assert.equal(display.paths[i]!.segments.filter(s => s.kind === "close").length, 1);
    const expected = reference[name].marks[i]!;
    // Compare to the associated glyph origin, excluding the unrelated
    // fallback-space positioning difference in the baseline fixture.
    for (let k = 0; k < 4; k++) close(mark[k]! - marked[i]!.matrix[4 + k % 2]!, expected[k]! - reference[name].glyphs[i + 6]![k % 2 ? "y" : "x"], `${name}: mark ${i} edge ${k}`, 0.2);
  }
  return glyphs;
}

// Actual WASM: @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Recorded, never run in tests.
for (const route of ["command", "file", "async", "sync"] as const) test(`mixed Arabic emphasis matches WASM through ${route}`, async () => {
  let baseline: ReturnType<typeof appearance> | undefined;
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
      const glyphs = appearance(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, name);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
      if (name === "plain") baseline = glyphs;
      for (let i = 0; i < glyphs.length; i++) {
        const glyph = glyphs[i]!, expected = reference[name].glyphs[i]!;
        close(glyph.advanceWidth, expected.advance, `${name}: glyph advance`);
        const ink = bounds(glyph.outline!.segments);
        for (let k = 0; k < 4; k++) close(ink[k]! - glyph.matrix[4 + k % 2]!, expected.bounds[k]!, `${name}: glyph outline`);
        if (name === "latin") close(glyph.matrix[4], expected.x, "Latin glyph origin", 0.3);
        else {
          const original = baseline![i]!, before = reference.plain.glyphs[i]!;
          close(glyph.matrix[4] - original.matrix[4], expected.x - before.x, `${name}: horizontal origin delta`);
          // Keep the existing next-paragraph leading rounding tolerance separate
          // from the marked line, whose baseline agrees within one twip.
          close(glyph.matrix[5] - original.matrix[5], expected.y - before.y, `${name}: baseline delta`, i < 20 ? 0.051 : 0.151);
          assert.equal(glyph.unicode, original.unicode);
          assert.equal(glyph.advanceWidth, original.advanceWidth);
        }
      }
    } finally {await fs.destroy();}
  }
});

for (const failure of ["output limit", "cancel publication"] as const) test(`mixed Arabic emphasis preserves storage on ${failure}`, async () => {
  const input = await fixture("direct"), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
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
  const signal = new AbortController().signal, style = {start: 0, length: 200000, bold: false, italic: false, emphasis: 1};
  assert.throws(() => docxBidiText("سلام".repeat(16385), [style], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("سلام", Array.from({length: 65537}, () => style), false, signal), /style working limit/);
  assert.throws(() => docxBidiText("سلام", [style], false, AbortSignal.abort()), {name: "AbortError"});
});
