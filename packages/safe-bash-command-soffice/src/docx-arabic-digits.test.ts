import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";
import reference from "./fixtures/docx-arabic-digits/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-arabic-digits/${name}.docx`, import.meta.url)));

test("numeric script selection does not broaden to Hebrew or strong Latin embedding runs", () => {
  for (const text of ["שלום 123", "سلام \u202a123 ABC\u202c"]) {
    const style = {start: 0, length: new TextEncoder().encode(text).length, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", size: 12, sizeCs: 24, bold: false, italic: false, boldCs: true} as const;
    const shaped = docxBidiText(text, [style], false, new AbortController().signal)!;
    for (const glyph of shaped.line(0, style.length).glyphs.filter(g => ["1", "2", "3", "A", "B", "C"].includes(g.unicode))) {
      assert.equal(glyph.size, 12);
      assert.equal(glyph.font, docxEmbeddedFont("Regular", "Arial"));
    }
  }
});
// Recorded actual LibreOffice WASM 24.8.8.0.0 output via
// @matbee/libreoffice-converter 2.7.2 (b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes);
  const actual = pdf.getPage(0).evaluateDisplayList().glyphs.filter((g, _, all) => g.unicode.trim() && g.baselineY === all[0]!.baselineY).sort((a, b) => a.matrix[4] - b.matrix[4]);
  const expected = [...reference[name]].sort((a, b) => a.x - b.x);
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) {
    const glyph = actual[i]!, target = expected[i]!;
    // Mirrored punctuation has different ToUnicode conventions in WASM.
    // Keep our logical lam-alef and punctuation extraction.
    assert.equal(glyph.unicode, target.text === "(" ? ")" : target.text === ")" ? "(" : target.text);
    assert.equal(glyph.fontName.split("+").at(-1), target.font.split("+").at(-1), `${name}: ${target.text} font`);
    assert.equal(glyph.fontSize, target.size, `${name}: ${target.text} size`);
    assert.ok(glyph.outline, "real shaped outlines");
    assert.ok(Math.abs(glyph.advanceWidth - target.advance) < 0.03, `${name}: ${target.text} advance ${glyph.advanceWidth} vs ${target.advance}`);
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < (["1", "2", "3"].includes(target.text) ? 0.3 : 1), `${name}: ${target.text} origin ${glyph.matrix[4]} vs ${target.x}`);
  }
  const digits = actual.filter(g => ["1", "2", "3"].includes(g.unicode));
  assert.equal(digits.map(g => g.unicode).join(""), "123");
}

for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`Arabic embedded numeric WASM metrics: ${name}`, async () => {
  const input = await fixture(name), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  appearance(await readFuseFile(fs, "/input.pdf"), name);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

for (const route of ["sync", "async", "file"] as const) test(`Arabic numeric controls survive the ${route} API`, async () => {
  for (const name of Object.keys(reference) as (keyof typeof reference)[]) {
    const input = await fixture(name), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    appearance(route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, name);
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  }
});

for (const failure of ["limit", "cancel"] as const) test(`Arabic numeric ${failure} preserves source and output`, async () => {
  const input = await fixture("arabic-digit-control-direct-after-size24"), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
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
