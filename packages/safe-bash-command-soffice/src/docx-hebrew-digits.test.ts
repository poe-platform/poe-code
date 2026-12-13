import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli, createStoredZipArchive} from "./index.js";
import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";
import reference from "./fixtures/docx-hebrew-digits/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-hebrew-digits/${name}.docx`, import.meta.url)));
type Route = "command" | "sync" | "async" | "file";

async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const io = {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, io) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: io.stdout, stderr: io.stderr
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Actual LibreOffice WASM 24.8.8.0.0 / @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, self-reported core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Record only numeric metrics;
// neighboring spaces and italic selection have their own controls.
for (const [name, expected] of Object.entries(reference)) test(`Hebrew numeric WASM metrics: ${name}`, async () => {
  const input = await fixture(name);
  for (const route of ["command", "sync", "async", "file"] as const) {
    const pdf = await convert(input, route);
    const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n").trim();
    assert.equal(text, expected.text, `${route}: logical extraction`);
    const digits = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => ["1", "2", "3"].includes(g.unicode));
    assert.equal(digits.length, 3);
    for (let i = 0; i < digits.length; i++) {
      const glyph = digits[i]!, target = expected.glyphs[i]!;
      assert.equal(glyph.unicode, target.text);
      assert.equal(glyph.fontName.split("+").at(-1), target.font, `${route}: font`);
      assert.equal(glyph.fontSize, target.size, `${route}: size`);
      assert.ok(glyph.outline?.segments.length, "real numeric outlines");
      assert.ok(Math.abs(glyph.advanceWidth - target.advance) < 0.03, `${route}: advance ${glyph.advanceWidth} vs ${target.advance}`);
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${route}: x ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(glyph.baselineY - target.y) < 0.2, `${route}: baseline ${glyph.baselineY} vs ${target.y}`);
    }
  }
});

for (const direction of ["ltr", "rtl"] as const) test(`Hebrew numeric ${direction} wrapping retains complex size and logical order across APIs`, async () => {
  const text = "שלום 123 ".repeat(6).trim(), encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr><w:bidi w:val="${direction === "rtl" ? 1 : 0}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="48"/><w:bCs/></w:rPr><w:t>${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr>${docxDocumentSuffix}`)
  });
  const results = [];
  for (const route of ["command", "sync", "async", "file"] as const) {
    const pdf = await convert(input, route);
    const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text)));
    assert.ok(lines.length > 2, "narrow paragraph wraps");
    assert.equal(lines.join(" "), text);
    const digits = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => ["1", "2", "3"].includes(g.unicode));
    assert.equal(digits.map(g => g.unicode).join(""), "123".repeat(6));
    assert.ok(new Set(digits.map(g => g.baselineY)).size > 2);
    for (const glyph of digits) {
      assert.equal(glyph.fontName.split("+").at(-1), "DejaVuSans-Bold");
      assert.equal(glyph.fontSize, 24);
      assert.ok(Math.abs(glyph.advanceWidth - 16.68) < 0.03, "WASM 24pt bold numeric advance");
    }
    results.push({lines, positions: digits.map(g => [g.matrix[4], g.baselineY].map(value => Math.round(value * 1000)))});
  }
  for (const result of results.slice(1)) assert.deepEqual(result, results[0], "all APIs measure before wrapping");
});

for (const failure of ["limit", "cancel"] as const) test(`Hebrew numeric ${failure} preserves source and previous output`, async () => {
  const input = await fixture("hebrew-digit-next-direct-after-size24"), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController();
  if (failure === "cancel") controller.abort();
  try {
    await assert.rejects(async () => createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
