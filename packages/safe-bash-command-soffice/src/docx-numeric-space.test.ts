import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";
import reference from "./fixtures/docx-numeric-space/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-numeric-space/${name}.docx`, import.meta.url)));
// Actual LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Keep compact painted metrics.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const actual = glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY).sort((a, b) => a.matrix[4] - b.matrix[4]);
  const expected = reference[name].filter(g => g.y === reference[name][0]!.y).sort((a, b) => a.x - b.x);
  assert.equal(actual.length, expected.length);
  for (const [i, glyph] of actual.entries()) {
    const target = expected[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), target.font, `${name}: ${i} font`);
    assert.equal(glyph.fontSize, target.size, `${name}: ${i} size`);
    assert.ok(Math.abs(glyph.baselineY - target.y) < 0.1);
    if (target.text === "H") assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.2, `${name}: H ${glyph.matrix[4]} vs ${target.x}`);
  }
  const word = name.includes("hebrew") ? "אבג" : "سلام";
  const middle = name.endsWith("plain-latin") ? word : `${word} 123`;
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
  assert.equal(text, `Before ${middle}${name.endsWith("digits-stop") ? "" : " HHH"} After\nSecond body paragraph.`);
}

// Sync and file cover both renderers; shared wrappers retain Arabic and Hebrew controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[])
if (route === "sync" || route === "file" || name === "numeric-neutral-next-arabic-24-digits-latin" || name === "numeric-neutral-next-hebrew-24-digits-latin")
test(`Numeric following space matches WASM: ${name} (${route})`, async () => {
  const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    appearance(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"), name);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});
for (const word of ["אבג", "سلام"])
for (const direction of ["ltr", "rtl"] as const)
for (const separator of [" ", "  ", ", ", ": "])
for (const split of [false, true])
test(`numeric neutral boundary: ${word}, ${direction}, ${JSON.stringify(separator)}, split ${split}`, () => {
  const prefix = `${word} 123`, text = `${prefix}${separator}HHH`;
  const length = new TextEncoder().encode(text).length;
  const boundary = new TextEncoder().encode(prefix).length;
  const style = {start: 0, length, size: 12, sizeCs: 24, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", bold: false, italic: false, boldCs: true} as const;
  const styles = split ? [{...style, length: boundary}, {...style, start: boundary, length: length - boundary, color: "FF0000"}] : [style];
  const shaped = docxBidiText(text, styles, false, new AbortController().signal, direction)!;
  const line = shaped.line(0, length);
  assert.equal(line.text, text);
  for (const glyph of line.glyphs.filter(g => g.index >= prefix.length)) {
    const complex = direction === "rtl" && glyph.unicode !== "H";
    assert.ok(glyph.font === docxEmbeddedFont(complex ? "UnicodeBold" : "Regular", "Arial"), "resolved neutral font");
    assert.equal(glyph.size, complex ? 24 : 12);
  }
  for (const glyph of line.glyphs.filter(g => ["1", "2", "3"].includes(g.unicode))) {
    assert.ok(glyph.font === docxEmbeddedFont("UnicodeBold", "Arial"), "resolved digit font");
    assert.equal(glyph.size, 24);
  }
  // RTL neutrals retain CTL metrics; LTR neutrals use Western metrics.
  // The line breaker and the reshaped line must agree.
  assert.ok(Math.abs(shaped.widthAt(boundary + separator.length - 1) - (direction === "rtl" ? 8.35546875 : 3.333984375)) < 0.001);
  const wrapped = shaped.line(boundary, length);
  assert.equal(wrapped.text, `${separator}HHH`);
  for (const glyph of wrapped.glyphs) {
    const original = line.glyphs.find(g => g.index === glyph.index)!;
    assert.equal(glyph.size, original.size);
    assert.ok(glyph.font === original.font);
  }
});

test("numeric boundary shaping retains paragraph/style bounds and cancellation", () => {
  const signal = new AbortController().signal;
  assert.throws(() => docxBidiText("אבג 123 HHH".repeat(7000), [], false, signal), /working limit/);
  assert.throws(() => docxBidiText("אבג 123 HHH", Array(65537).fill({start: 0, length: 0}), false, signal), /working limit/);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => docxBidiText("אבג 123 HHH", [], false, controller.signal), {name: "AbortError"});
});

for (const failure of ["limit", "cancel"] as const) test(`numeric boundary ${failure} preserves atomic output and source`, async () => {
  const input = await fixture("numeric-neutral-next-hebrew-24-digits-latin"), fs = createMemoryFuseFileSystem();
  const previous = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController();
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
  fs.write = async (...args) => {
    assert.ok(args[3].length <= 16384);
    return write(...args);
  };
  const publish = fs.publish!.bind(fs);
  fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
    for await (const bytes of chunks) {
      assert.ok(bytes.length <= 16384);
      if (failure === "cancel") controller.abort();
      yield bytes;
    }
  })(), options);
  try {
    await assert.rejects(async () => createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : /limit/i);
    fs.read = read;
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
