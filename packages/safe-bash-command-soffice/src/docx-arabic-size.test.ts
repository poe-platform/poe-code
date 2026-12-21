import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-arabic-size/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-size/${name}.docx`, import.meta.url)));
// Recorded from @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes), expected = reference[name];
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
  assert.equal(text.trim(), "Before سلام ABC سلام After\nSecond body paragraph.");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  const arabic = glyphs.filter(g => g.fontName.includes("DejaVu")).sort((a, b) => a.matrix[4] - b.matrix[4]);
  assert.equal(arabic.length, 6);
  for (let i = 0; i < arabic.length; i++) {
    const glyph = arabic[i]!;
    assert.equal(glyph.fontSize, expected.arabicSize, `${name}: Arabic size`);
    assert.ok(glyph.outline, "Arabic has real shaped outlines");
    assert.ok(Math.abs(glyph.advanceWidth - expected.arabicAdvances[i % 3]!) < 0.025, `${name}: Arabic advance`);
  }
  const latin = glyphs.filter(g => !g.fontName.includes("DejaVu"));
  assert.equal(latin.map(g => g.unicode).join(""), "BeforeABCAfterSecondbodyparagraph.");
  assert.ok(latin.every((g, i) => g.fontSize === (i >= 6 && i < 9 ? expected.latinSize : 12)));
  assert.ok(Math.abs(latin[6]!.matrix[4] - expected.latinX) < 1, `${name}: ABC position ${latin[6]!.matrix[4]}`);
  assert.ok(Math.abs(latin[9]!.matrix[4] - expected.afterX) < 1, `${name}: After position ${latin[9]!.matrix[4]}`);
  assert.ok(Math.abs(latin[0]!.baselineY - expected.firstBaseline) < 0.1, `${name}: first baseline ${latin[0]!.baselineY}`);
  // Allow a quarter point for Writer paragraph-device rounding.
  assert.ok(Math.abs(latin[14]!.baselineY - expected.secondBaseline) < 0.25, `${name}: next paragraph baseline ${latin[14]!.baselineY}`);
}

for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`Arabic szCs preserves mixed-run sizes and WASM metrics: ${name}`, async () => {
  const input = await fixture(name), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  appearance(await readFuseFile(fs, "/input.pdf"), name);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

for (const route of ["sync", "async", "file"] as const) test(`Arabic szCs survives the ${route} API`, async () => {
  const input = await fixture("direct"), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
  appearance(route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, "direct");
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

for (const failure of ["limit", "cancel"] as const) test(`Arabic szCs ${failure} preserves source and published output`, async () => {
  const input = await fixture("direct"), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController();
  if (failure === "cancel") controller.abort();
  await assert.rejects(async () => createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "cancel" ? {name: "AbortError"} : /limit/i);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

for (const convert of [runSofficeCliSync, runSofficeCli]) test(`Arabic sizes resolve defaults, paragraph and character chains (${convert.name})`, async () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraphs = [
    ["", ""],
    ['<w:pStyle w:val="ParagraphChild"/>', ""],
    ['<w:pStyle w:val="ParagraphChild"/>', '<w:rStyle w:val="CharacterChild"/>'],
    ['<w:pStyle w:val="ParagraphChild"/>', '<w:rStyle w:val="CharacterChild"/><w:szCs w:val="16"/>']
  ];
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}">
      <w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:szCs w:val="16"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="ParagraphBase"><w:rPr><w:szCs w:val="48"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="ParagraphBase"/></w:style>
      <w:style w:type="character" w:styleId="CharacterBase"><w:name w:val="CharacterBase"/><w:rPr><w:szCs w:val="24"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="CharacterChild"><w:name w:val="CharacterChild"/><w:basedOn w:val="CharacterBase"/></w:style>
    </w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraphs.map(([paragraph, run]) => `<w:p><w:pPr>${paragraph}</w:pPr><w:r><w:rPr>${run}</w:rPr><w:t>سلام ABC سلام</w:t></w:r></w:p>`).join("")}</w:body></w:document>`)
  });
  const files = new Map([["/input.docx", input]]), result = await convert(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, 36);
  for (let i = 0; i < glyphs.length; i++) {
    const glyph = glyphs[i]!;
    assert.equal(glyph.fontSize, glyph.fontName.includes("DejaVu") ? [8, 24, 12, 8][Math.floor(i / 9)] : 12);
  }
  assert.deepEqual(files.get("/input.docx"), input);
});

test("sync Arabic sizes preserve inherited/reset, small and Western-only formatting", async () => {
  for (const name of ["plain", "inherited", "reset", "small", "western"] as const) {
    const input = await fixture(name), files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    appearance(files.get("/input.pdf")!, name);
    assert.deepEqual(files.get("/input.docx"), input);
  }
});

test("sync Arabic shaping enforces its working limit before publication", () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:szCs w:val="48"/></w:rPr><w:t>${"سلام ".repeat(14000)}</w:t></w:r></w:p></w:body></w:document>`)});
  const previous = new TextEncoder().encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /bidi paragraph working limit/);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.pdf"), previous);
});

test("complex size controls mixed-script wrapping and line height in both renderers", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:sz w:val="24"/><w:szCs w:val="48"/></w:rPr><w:t>سلام ABC سلام</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="4160"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>')});
  let baselines: number[] | undefined;
  for (const convert of [runSofficeCliSync, runSofficeCli]) {
    const files = new Map([["/input.docx", input]]), result = await convert(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines));
    assert.deepEqual(lines.map(line => line.text.trim()), ["سلام ABC", "سلام"]);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(g => g.matrix[4] >= 54 && g.matrix[4] + g.advanceWidth <= 154.01));
    const actual = [...new Set(glyphs.map(g => g.baselineY))];
    assert.equal(actual.length, 2);
    assert.ok(actual[0]! - actual[1]! >= 27, "24pt Arabic determines the line height");
    if (baselines) actual.forEach((baseline, index) => assert.ok(Math.abs(baseline - baselines![index]!) < 0.001));
    baselines = actual;
    assert.deepEqual(files.get("/input.docx"), input);
  }
});
