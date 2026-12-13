import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-bidi-math/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-bidi-math/${name}.docx`, import.meta.url)));
// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2 (b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`inline math composes with bidi text: ${name}, ${route}`, async () => {
  const input = fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    const display = pdf.getPage(0).evaluateDisplayList();
    const glyphs = display.glyphs.filter(g => g.unicode.trim()).sort((a, b) => a.matrix[4] - b.matrix[4]);
    assert.ok(glyphs.every(g => g.outline && !g.unicode.includes("\ufffc")), "text and equations retain vector outlines");
    const digits = glyphs.filter(g => "12345".includes(g.unicode));
    assert.equal(digits.map(g => g.unicode).join(""), name.includes("noobject") ? "" : "12345");
    assert.equal(glyphs.map(g => g.unicode).join(""), reference[name].visualText, "visual order matches WASM");
    for (let i = 1; i < digits.length; i++) assert.ok(Math.abs(digits[i]!.matrix[4] - digits[i - 1]!.matrix[4] - 6) < 0.01);
    const referenceDigits = reference[name].digits;
    // Preserve the existing fallback-space/rounding differences (< 0.8pt),
    // while checking the independent formula baseline and physical placement.
    digits.forEach((g, i) => {
      assert.ok(Math.abs(g.matrix[4] - referenceDigits[i]!.x) < 0.8);
      assert.ok(Math.abs(792 - g.baselineY - referenceDigits[i]!.y) < 0.25);
    });
    assert.ok(digits.every(g => g.fontSize === 12 && g.fontName === "LiberationSerif"));
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const failure of ["output limit", "cancel publication"] as const) test(`inline bidi equations preserve storage on ${failure}`, async () => {
  const input = await fixture("arabic-rtl"), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), cancelled = new Error("cancel equation publication");
  const publish = fs.publish!.bind(fs);
  if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
    const source = (async function* () { for await (const bytes of chunks) { controller.abort(cancelled); yield bytes; } })();
    return publish(parent, name, source, options);
  };
  await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  await fs.destroy();
});

test("equation shaping retains bounded paragraph/style working sets and cancellation", () => {
  const signal = new AbortController().signal, style = {start: 0, length: 8, bold: false, italic: false, math: {width: 2.5, ascent: 1, descent: 0.2, display: false, runs: [], bars: []}};
  assert.throws(() => docxBidiText("سلام".repeat(16385), [style], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("سلام", Array.from({length: 65537}, () => style), false, signal), /style working limit/);
  const shape = docxBidiText("A\ufffcB", [{...style, start: 1, length: 3}], false, signal, "rtl")!;
  assert.equal(shape.widthAt(1), 30);
  const line = shape.line(0, 5);
  assert.equal(line.equations.length, 1);
  assert.equal(line.anchor(4), line.equations[0]!.x + 30);
  assert.ok(line.glyphs.every(g => !g.actualText?.includes("\ufffc")));
  const controller = new AbortController(); controller.abort();
  assert.throws(() => docxBidiText("سلام", [style], false, controller.signal), {name: "AbortError"});
});


function equationDocument(math: string, repeat = 1) {
  const line = `<w:r><w:t xml:space="preserve">سلام </w:t></w:r><m:oMath>${math}</m:oMath><w:r><w:t xml:space="preserve"> After </w:t></w:r>`;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><w:pPr><w:bidi/></w:pPr>${line.repeat(repeat)}</w:p><w:sectPr><w:pgSz w:w="5000" w:h="15840"/></w:sectPr></w:body></w:document>`)});
}

const fraction = '<m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f>';
test("bidi equations wrap with intact fraction bars and line metrics across PDF routes", async () => {
  const input = equationDocument(fraction, 8), results: number[][][] = [];
  for (const convert of [runSofficeCliSync, runSofficeCli]) {
    const files = new Map([["/input.docx", input]]), result = await convert(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
    const numerators = display.glyphs.filter(g => g.unicode === "1").sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    const denominators = display.glyphs.filter(g => g.unicode === "2").sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    assert.equal(numerators.length, 8); assert.equal(denominators.length, 8); assert.equal(display.paths.length, 8);
    assert.ok(new Set(numerators.map(g => g.baselineY)).size > 1, "equation width participates in wrapping");
    for (let i = 0; i < 8; i++) {
      assert.ok(numerators[i]!.baselineY > denominators[i]!.baselineY + 6);
      assert.ok(Math.abs(numerators[i]!.matrix[4] - denominators[i]!.matrix[4]) < 0.1);
      assert.ok(display.paths.some(path => path.segments.every(point => !('y' in point) || point.y > denominators[i]!.bbox[3] && point.y < numerators[i]!.bbox[1])));
    }
    results.push(numerators.map(g => [g.matrix[4], g.baselineY]));
  }
  assert.equal(results[0]!.length, results[1]!.length);
  results[0]!.forEach((point, i) => point.forEach((value, axis) => assert.ok(Math.abs(value - results[1]![i]![axis]!) < 0.1, "retained and buffered equations agree")));
});

for (const convert of [runSofficeCliSync, runSofficeCli])
for (const math of ['<m:r><m:t>' + '1'.repeat(4097) + '</m:t></m:r>', '<m:r><m:t>' + '1'.repeat(100) + '</m:t></m:r>'])
test(`bidi equations preserve output on bounded math failure (${convert.name}, ${math.length})`, async () => {
  const input = equationDocument(math), saved = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const result = await convert(args, files);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /equation|limit/i);
  assert.deepEqual(files.get("/input.pdf"), saved);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const convert of [runSofficeCliSync, runSofficeCli]) test(`bare RTL equation exposes formula text without an object placeholder (${convert.name})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><w:pPr><w:bidi/></w:pPr><m:oMath><m:r><m:t>12345</m:t></m:r></m:oMath></w:p></w:body></w:document>')});
  const files = new Map([["/input.docx", input]]), result = await convert(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("");
  assert.equal(text.trim(), "12345");
});

for (const convert of [runSofficeCliSync, runSofficeCli]) test(`equations and pictures share bidi object placement (${convert.name})`, async () => {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-bidi-image/bidi-image-arabic-rtl.docx", import.meta.url)));
  const entries = Object.fromEntries(readZipArchiveEntries(source));
  const xml = new TextDecoder().decode(entries["word/document.xml"]);
  entries["word/document.xml"] = new TextEncoder().encode(xml.replace("</w:p>", '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>12345</m:t></m:r></m:oMath></w:p>'));
  const input = createStoredZipArchive(entries), files = new Map([["/input.docx", input]]);
  const result = await convert(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {images, glyphs} = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(images.length, 1);
  const digits = glyphs.filter(g => "12345".includes(g.unicode));
  assert.equal(digits.map(g => g.unicode).join(""), "12345");
  assert.ok(digits.every(g => g.outline && g.fontSize === 12));
  assert.ok(digits.at(-1)!.matrix[4] + 6 <= images[0]!.matrix[4]!, "RTL equation clears the preceding picture");
  assert.deepEqual(files.get("/input.docx"), input);
});
