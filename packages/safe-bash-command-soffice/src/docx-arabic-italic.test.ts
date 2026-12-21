import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive} from "./index.js";
import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";
import reference from "./fixtures/docx-arabic-italic/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-italic/${name}.docx`, import.meta.url)));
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
    assert.equal(glyph.fontSize, 12, `${name}: Arabic size`);
    assert.ok(Math.abs(glyph.matrix[2] / glyph.matrix[3] - expected.arabicSkew) < 1e-6, `${name}: Arabic italic skew`);
    assert.ok(glyph.outline, "Arabic has real shaped outlines");
    assert.ok(Math.abs(glyph.advanceWidth - expected.arabicAdvances[i % 3]!) < 0.025, `${name}: Arabic advance`);
  }
  const latin = glyphs.filter(g => !g.fontName.includes("DejaVu"));
  assert.equal(latin.map(g => g.unicode).join(""), "BeforeABCAfterSecondbodyparagraph.");
  assert.ok(latin.every(g => g.fontSize === 12 && g.matrix[2] === 0));
  assert.ok(latin.every((g, i) => g.fontName.includes("Italic") === (name === "western" && i >= 6 && i < 9)), "Western italic stays on ABC");
  assert.ok(Math.abs(latin[6]!.matrix[4] - expected.latinX) < 1, `${name}: ABC position ${latin[6]!.matrix[4]}`);
  assert.ok(Math.abs(latin[9]!.matrix[4] - expected.afterX) < 1, `${name}: After position ${latin[9]!.matrix[4]}`);
  assert.ok(Math.abs(latin[0]!.baselineY - expected.firstBaseline) < 0.1, `${name}: first baseline ${latin[0]!.baselineY}`);
  // The upright control has the same 0.15pt baseline rounding difference.
  assert.ok(Math.abs(latin[14]!.baselineY - expected.secondBaseline) < 0.2, `${name}: next paragraph baseline ${latin[14]!.baselineY}`);
}

for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`Arabic iCs preserves mixed-run posture and WASM metrics: ${name}`, async () => {
  const input = await fixture(name), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  appearance(await readFuseFile(fs, "/input.pdf"), name);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

for (const route of ["async", "file"] as const) test(`Arabic iCs survives the ${route} API`, async () => {
  const input = await fixture("direct"), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  appearance(route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, "direct");
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`Arabic iCs survives the sync API: ${name}`, async () => {
  const input = await fixture(name), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  appearance(files.get("/input.pdf")!, name);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["limit", "cancel"] as const) test(`Arabic iCs ${failure} preserves source and published output`, async () => {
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

for (const [name, defaults, styles, paragraph, run, italic] of [
  ["sole property", "", "", "", "<w:iCs/>", true],
  ["document default", "<w:iCs/>", "", "", "", true],
  ["paragraph style", "", '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:iCs/></w:rPr></w:style>', '<w:pStyle w:val="P"/>', "", true],
  ["character toggles default", "<w:iCs/>", '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:iCs/></w:rPr></w:style>', "", '<w:rStyle w:val="C"/>', false],
  ["false style preserves default", "<w:iCs/>", '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:iCs w:val="off"/></w:rPr></w:style>', "", '<w:rStyle w:val="C"/>', true],
  ["direct reset", "<w:iCs/>", "", "", '<w:iCs w:val="false"/>', false]
] as const) test(`Arabic iCs resolves ${name} without affecting Latin`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`),
    "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr>${paragraph}</w:pPr><w:r><w:rPr>${run}</w:rPr><w:t>سلام ABC سلام</w:t></w:r></w:p>${docxDocumentSuffix}`)
  });
  const files = new Map([["/input.docx", input]]), result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n").trim(), "سلام ABC سلام");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.filter(g => g.fontName.includes("DejaVu")).length, 6);
  for (const glyph of glyphs) assert.equal(glyph.matrix[2] !== 0, italic && glyph.fontName.includes("DejaVu"));
});

test("Arabic italic preserves wrapping, advances and baselines", async () => {
  const text = "سلام ABC سلام ".repeat(30).trim();
  const results = [];
  for (const italic of [false, true]) {
    const encode = (value: string) => new TextEncoder().encode(value);
    const input = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
      "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr><w:ind w:left="5000"/></w:pPr><w:r><w:rPr><w:iCs w:val="${Number(italic)}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>${docxDocumentSuffix}`)
    });
    const files = new Map([["/input.docx", input]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines));
    assert.ok(lines.length > 3);
    assert.equal(lines.map(l => l.text).join(" "), text);
    results.push(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, x: g.matrix[4], y: g.matrix[5], advance: g.advanceWidth})));
  }
  assert.deepEqual(results[1], results[0]);
});

test("Arabic italic cancellation during publication preserves the destination and closes storage", async () => {
  const input = await fixture("direct"), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), failure = new Error("cancel italic publication");
  const scratch = new Set<unknown>(); let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {
    const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;
  };
  fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
  fs.publish = async (parent, name, chunks, options) => {
    const source = (async function* () { for await (const bytes of chunks) { controller.abort(failure); yield bytes; } })();
    return publish(parent, name, source, options);
  };
  await assert.rejects(runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}}), error => error === failure);
  // Small conversions can stay in the retained cache without scratch files.
  assert.equal(closed, created);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

test("Arabic italic defaults preserve an adjacent page field", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:iCs/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve"> سلام</w:t></w:r></w:p>${docxDocumentSuffix}`)
  });
  const files = new Map([["/input.docx", input]]), result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n").trim(), "1 سلام");
});
