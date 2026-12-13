import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-bidi-wrap-space/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-bidi-wrap-space/${name}.docx`, import.meta.url)));
// Actual LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Keep compact painted metrics.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  const word = name.includes("hebrew") ? "אבג" : "سلام";
  assert.equal(glyphs.map(g => g.unicode).join(""), word.repeat(name.endsWith("plain-1") ? 1 : 40));
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, reference[name].length);
  for (const [index, baseline] of baselines.entries()) {
    const line = glyphs.filter(g => g.baselineY === baseline), target = reference[name][index]!;
    assert.equal(line.map(g => g.unicode).join("").length, target.count);
    const x = Math.min(...line.map(g => g.matrix[4]));
    assert.ok(Math.abs(x - target.x) < 0.31, `${name} line ${index}: x=${x}, expected ${target.x}`);
    assert.ok(Math.abs(baseline - target.y) < 0.1);
    for (const glyph of line) {
      assert.equal(glyph.fontName.split("+").at(-1), target.font);
      assert.equal(glyph.fontSize, target.size);
      assert.ok(glyph.outline);
    }
  }
}

// Sync and file cover both renderers; shared wrappers retain Hebrew and Arabic wrap controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[])
if (route === "sync" || route === "file" || name === "bidi-space-fit-hebrew-434" || name === "bidi-space-fit-arabic-416")
test(`Wrapped RTL space fits the line: ${name} (${route})`, async () => {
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
for (const characterSpacing of [-20, 0, 40])
for (const bordered of [false, true])
test(`fits partial RTL separators with inline anchors: ${word}, tracking ${characterSpacing}, border ${bordered}`, () => {
  const prefix = `\ufffc${word}`, text = `${prefix}   ${word}`;
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  const styles = [
    {start: 0, length: 3, bold: false, italic: false, image: {width: 24, height: 12}},
    {start: 3, length: bytes(text) - 3, bold: false, italic: false, size: 11, sizeCs: 11,
      fontFamilyCs: "DejaVu Sans", characterSpacing,
      ...(bordered ? {border: {width: 1, space: 2, color: "000000"}} : {})}
  ];
  const signal = new AbortController().signal;
  const paragraph = docxBidiText(text, styles, false, signal, "rtl")!;
  for (const spaces of [0, 1, 2, 3]) {
    const fitted = prefix + " ".repeat(spaces);
    const expected = docxBidiText(fitted, styles, false, signal, "rtl")!.line(0, bytes(fitted));
    const actual = paragraph.line(0, bytes(prefix), expected.width + 0.001);
    assert.ok(Math.abs(actual.width - expected.width) < 1e-8);
    assert.deepEqual(actual.images, expected.images);
    assert.equal(actual.anchor(3), expected.anchor(3));
    assert.deepEqual(actual.borders, expected.borders);
    assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.x, g.advance]),
      expected.glyphs.filter(g => g.unicode !== " ").map(g => [g.unicode, g.x, g.advance]));
  }
});
