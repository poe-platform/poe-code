import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {CosByteLexer, dictGet, parseContentOperators, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";
import reference from "./fixtures/docx-arabic-scale/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-scale/${name}.docx`, import.meta.url)));
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes);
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
      if (token.value === "BT") { assert.equal(textDepth, 0); textDepth++; }
      if (token.value === "ET") { assert.equal(textDepth, 1); textDepth--; }
    }
    assert.equal(textDepth, 0);
    assert.deepEqual(operators, [...parseContentOperators(bytes)].map(op => op.operator), "legal PDF token boundaries");
  }
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
  assert.equal(text.trim(), `Before ${name === "latin" ? "ABCD ABC ABCD" : "سلام ABC سلام"} After\nSecond body paragraph.`);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim()).sort((a, b) => b.matrix[5] - a.matrix[5] || a.matrix[4] - b.matrix[4]);
  assert.equal(glyphs.length, reference[name].length);
  assert.ok(glyphs.every(g => g.outline && g.matrix[3] === 1));
  return glyphs;
}
// Recorded actual WASM output: @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; LibreOfficeDev 24.8.8.0.0.
// Compare each property to its own baseline: the existing fallback-space widths
// differ from Writer and are independent of scaling. Lam-alef stays logical.
for (const route of ["command", "file", "async", "sync"] as const) test(`mixed Arabic scaling matches WASM glyph deltas through ${route}`, async () => {
  let baseline: ReturnType<typeof appearance> | undefined;
  for (const name of ["plain", "direct", "inherited", "reset", "half", "latin"] as const) {
    const input = await fixture(name), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const glyphs = appearance(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, name);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(files.get("/input.docx"), input);
    await fs.destroy();
    if (name === "plain") baseline = glyphs;
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i]!, expected = reference[name][i]!;
      assert.ok(Math.abs(g.advanceWidth - expected.advance) < 0.025, "glyph widths match recorded WASM geometry");
      assert.ok(Math.abs(g.baselineY - expected.y) < 0.2, "paragraph baselines match WASM rounding");
      const xs: number[] = [], ys: number[] = [];
      for (const segment of g.outline!.segments) for (const [key, value] of Object.entries(segment))
        if (typeof value === "number") (key.startsWith("x") ? xs : ys).push(value);
      const bounds = [Math.min(...xs) - g.matrix[4], Math.min(...ys) - g.matrix[5], Math.max(...xs) - g.matrix[4], Math.max(...ys) - g.matrix[5]];
      for (let k = 0; k < bounds.length; k++) assert.ok(Math.abs(bounds[k]! - expected.bounds[k]!) < 0.025, `${route}/${name} glyph ${i}: outline bound ${k}`);
      if (name === "latin") {
        assert.ok(Math.abs(g.matrix[4] - expected.x) < 0.3, `Latin control glyph ${i}`);
      } else {
        const original = baseline![i]!;
        const delta = g.matrix[4] - original.matrix[4], expectedDelta = expected.x - reference.plain[i]!.x;
        // Writer positions runs in twips; compare property deltas separately
        // from the unrelated fallback-space baseline difference.
        assert.ok(Math.abs(delta - expectedDelta) < 0.2, `${route}/${name} glyph ${i} (${g.unicode}): delta ${delta}, expected ${expectedDelta}`);
        assert.equal(g.unicode, original.unicode);
        assert.equal(g.matrix[0], expected.scale, "horizontal glyph transform");
        assert.equal(g.outline!.segments.length, original.outline!.segments.length);
        for (let p = 0; p < g.outline!.segments.length; p++) {
          const actualPath = g.outline!.segments[p]!, originalPath = original.outline!.segments[p]!;
          for (const [key, value] of Object.entries(actualPath)) {
            const before = Reflect.get(originalPath, key) as unknown;
            if (typeof value === "number" && typeof before === "number") {
              const wanted = key.startsWith("x") ? (before - original.matrix[4]) * expected.scale + g.matrix[4] : before;
              assert.ok(Math.abs(value - wanted) < 1e-5, "scale outlines horizontally without changing height");
            } else assert.equal(value, before);
          }
        }
        assert.equal(g.matrix[5], original.matrix[5], "neighboring baselines stay fixed");
      }
    }
  }
});

for (const failure of ["output limit", "cancel publication"] as const) test(`mixed Arabic scaling preserves storage on ${failure}`, async () => {
  // An unused stored member exceeds both the published 4 MiB and current 8 MiB caches,
  // independently of the fonts and PDF objects allocated during conversion.
  const input = createStoredZipArchive({
    ...Object.fromEntries(readZipArchiveEntries(await fixture("direct"))),
    "unused.bin": new Uint8Array(9 * 1024 * 1024)
  }), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), cancelled = new Error("cancel scaling publication");
  const scratch = new Set<unknown>(); let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
  fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
  if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
    const source = (async function* () { for await (const bytes of chunks) { controller.abort(cancelled); yield bytes; } })();
    return publish(parent, name, source, options);
  };
  await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
  assert.ok(created > 0, "conversion spills beyond the retained cache");
  assert.equal(closed, created); assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  await fs.destroy();
});

test("scaled shaping retains bounded paragraph/style working sets and cancellation", () => {
  const signal = new AbortController().signal, style = {start: 0, length: 8, bold: false, italic: false, horizontalScale: 150};
  assert.throws(() => docxBidiText("سلام".repeat(16385), [style], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("سلام", Array.from({length: 65537}, () => style), false, signal), /style working limit/);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => docxBidiText("سلام", [style], false, controller.signal), {name: "AbortError"});
});

test("horizontal scaling controls mixed Arabic wrapping in retained and buffered output", async () => {
  const text = "سلام ABC سلام ".repeat(12).trim(), encode = (value: string) => new TextEncoder().encode(value);
  const results: string[][] = [];
  for (const scale of [100, 150, 50]) {
    const input = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
      "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr><w:ind w:left="5000"/></w:pPr><w:r><w:rPr><w:w w:val="${scale}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>${docxDocumentSuffix}`)
    });
    for (const convert of [runSofficeCliSync, runSofficeCli]) {
      const files = new Map([["/input.docx", input]]), result = await convert(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(files.get("/input.pdf")!);
      const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines));
      assert.equal(lines.map(l => l.text).join(" "), text);
      for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
        assert.ok(glyph.matrix[4] >= 54 + 250 - 1);
        assert.ok(glyph.matrix[4] + glyph.advanceWidth <= 558 + 1);
      }
      results.push(lines.map(l => l.text));
      assert.deepEqual(files.get("/input.docx"), input);
    }
    assert.deepEqual(results.at(-2), results.at(-1));
  }
  assert.ok(results[2]!.length > results[0]!.length, "expanded text wraps sooner");
  assert.ok(results[4]!.length < results[0]!.length, "condensed text fits more words per line");
});

for (const horizontalScale of [50, 150]) test(`scale ${horizontalScale} keeps Arabic combining marks attached`, () => {
  const text = "السَّلَامُ", length = new TextEncoder().encode(text).length;
  const shape = (scale: number) => docxBidiText(text, [{start: 0, length, bold: false, italic: false, horizontalScale: scale}], false, new AbortController().signal)!;
  const original = shape(100).line(0, length), scaled = shape(horizontalScale), line = scaled.line(0, length);
  for (let i = 0; i < line.glyphs.length; i++) {
    const glyph = line.glyphs[i]!, before = original.glyphs[i]!;
    assert.equal(glyph.id, before.id);
    assert.equal(glyph.unicode, before.unicode);
    assert.ok(Math.abs(glyph.x - before.x * horizontalScale / 100) < 1e-8, "scale glyph positions including mark offsets");
    assert.equal(glyph.y, before.y);
  }
  let width = 0;
  for (let byte = 0; byte < length; byte++) width += scaled.widthAt(byte);
  assert.ok(Math.abs(width - line.width) < 1e-8, "wrapping and painting use the same width");
});
