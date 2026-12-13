import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {CosByteLexer, dictGet, parseContentOperators, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive} from "./index.js";
import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-arabic-border/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-border/${name}.docx`, import.meta.url)));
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
  const display = pdf.getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.unicode.trim()).sort((a, b) => b.matrix[5] - a.matrix[5] || a.matrix[4] - b.matrix[4]);
  assert.equal(glyphs.length, reference[name].glyphs.length);
  assert.ok(glyphs.every(g => g.outline && g.fontSize === 12));
  return {glyphs, paths: display.paths};
}
// Recorded actual WASM output: @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; LibreOfficeDev 24.8.8.0.0.
// Compare each property to its own baseline: the existing fallback-space widths
// differ from Writer and are independent of borders. Lam-alef stays logical.
for (const route of ["command", "file", "async", "sync"] as const) test(`mixed Arabic borders match WASM glyph deltas through ${route}`, async () => {
  let baseline: ReturnType<typeof appearance> | undefined;
  for (const name of ["plain", "direct", "inherited", "reset", "no-padding", "latin"] as const) {
    const input = await fixture(name), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    const original = input.slice();
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const display = appearance(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, name);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    await fs.destroy();
    const {glyphs, paths} = display;
    if (name === "plain") baseline = display;
    assert.equal(paths.length, reference[name].paths.length, "paint each resolved script portion, with joining edges");
    for (let p = 0; p < paths.length; p++) {
      const path = paths[p]!, target = reference[name].paths[p]!;
      assert.equal(path.strokeWidth, target.width);
      assert.deepEqual(path.strokeColor, target.color);
      const points = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
      assert.equal(points.length, target.points.length);
      // Compare portion bounds after removing the pre-existing script spacing
      // difference at that portion's origin. Border padding must add no drift.
      const anchor = p < 6 ? 6 : p < 8 ? 9 : 12;
      const drift = name === "latin" ? 0 : baseline!.glyphs[anchor]!.matrix[4] - reference.plain.glyphs[anchor]!.x;
      points.forEach((point, i) => point.forEach((value, axis) =>
        assert.ok(Math.abs(value - target.points[i]![axis]! - (axis === 0 ? drift : 0)) < 0.35,
          `${route}/${name} path ${p} coordinate ${i}/${axis}: ${value} vs ${target.points[i]![axis]} (baseline drift ${drift})`)));
    }
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i]!, expected = reference[name].glyphs[i]!;
      assert.ok(Math.abs(g.advanceWidth - expected.advance) < 0.025, "glyph widths match recorded WASM geometry");
      if (name === "latin") {
        assert.ok(Math.abs(g.matrix[4] - expected.x) < 0.3, `Latin control glyph ${i}`);
      } else {
        const original = baseline!.glyphs[i]!;
        const delta = g.matrix[4] - original.matrix[4], expectedDelta = expected.x - reference.plain.glyphs[i]!.x;
        assert.ok(Math.abs(delta - expectedDelta) < 0.04, `${route}/${name} glyph ${i} (${g.unicode}): delta ${delta}, expected ${expectedDelta}`);
        assert.equal(g.unicode, original.unicode);
        assert.equal(g.outline!.segments.length, original.outline!.segments.length);
        for (let p = 0; p < g.outline!.segments.length; p++) {
          const actualPath = g.outline!.segments[p]!, originalPath = original.outline!.segments[p]!;
          for (const [key, value] of Object.entries(actualPath)) {
            const before = Reflect.get(originalPath, key) as unknown;
            if (typeof value === "number" && typeof before === "number")
              assert.ok(Math.abs(value - before - (key.startsWith("x") ? delta : key.startsWith("y") ? g.matrix[5] - original.matrix[5] : 0)) < 1e-5, "borders only translate joined outlines");
            else assert.equal(value, before);
          }
        }
        assert.equal(g.advanceWidth, original.advanceWidth, "borders do not stretch glyph geometry");
        const verticalDelta = g.matrix[5] - original.matrix[5];
        assert.ok(Math.abs(verticalDelta + expected.y - reference.plain.glyphs[i]!.y) < 0.2, "border clearance moves neighboring baselines by the WASM delta");
      }
    }
  }
});

for (const failure of ["output limit", "cancel publication"] as const) test(`mixed Arabic borders preserve storage on ${failure}`, async () => {
  const input = await fixture("direct"), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), cancelled = new Error("cancel border publication");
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
  assert.equal(closed, created); assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  await fs.destroy();
});

test("bordered shaping retains bounded paragraph/style working sets and cancellation", () => {
  const signal = new AbortController().signal, style = {start: 0, length: 8, bold: false, italic: false, border: {width: 0.5, space: 3, color: "FF0000"}};
  assert.throws(() => docxBidiText("سلام".repeat(16385), [style], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("سلام", Array.from({length: 65537}, () => style), false, signal), /style working limit/);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => docxBidiText("سلام", [style], false, controller.signal), {name: "AbortError"});
});

test("bordered mixed text wraps to the same lines in retained and buffered PDF", async () => {
  const text = "سلام ABC سلام ".repeat(6).trim(), encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr><w:ind w:left="6500"/></w:pPr><w:r><w:rPr><w:bdr w:val="single" w:sz="4" w:space="3" w:color="FF0000"/></w:rPr><w:t>${text}</w:t></w:r></w:p>${docxDocumentSuffix}`)
  });
  const results = [];
  for (const convert of [runSofficeCliSync, runSofficeCli]) {
    const files = new Map([["/input.docx", input]]), result = await convert(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text)));
    assert.ok(lines.length > 2);
    assert.equal(lines.join(" "), text);
    results.push(lines);
  }
  assert.deepEqual(results[0], results[1], "border padding is counted once by each layout route");
});
