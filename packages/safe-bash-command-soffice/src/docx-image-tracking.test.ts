import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-image-tracking/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
// Recorded @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0:
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Unused input styles omitted.
// Sync and file cover both renderers; shared wrappers retain LTR and RTL tracking controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[])
if (route === "sync" || route === "file" || name === "bidi-image-detail-ltr-trackminus20" || name === "bidi-image-detail-rtl-track40")
test(`inline image tracking matches WASM: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-image-tracking/${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const {images, glyphs} = pdf.getPage(0).evaluateDisplayList(), expected = reference[name];
    assert.equal(images.length, 1);
    const image = images[0]!;
    assert.deepEqual(image.matrix.slice(0, 4), [24, 0, 0, 12]);
    // The composed RTL line now uses inclusive whole-twip alignment. Its
    // raw width is 24pt of image, 16pt of tracking, and bundled 2048-UPEM
    // hmtx widths: After=4325, shaped Arabic=4206, two DejaVu spaces=2*651.
    // Remove only that line translation from the historical native comparison;
    // docx-body-bidi-alignment.test.ts independently checks exact alignment.
    const composedWidth = 24 + 16 + (4325 + 4206 + 2 * 651) * 12 / 2048;
    const alignmentShift = name === "bidi-image-compose-rtl-spacing"
      ? composedWidth - (Math.round(composedWidth * 20) - 1) / 20 : 0;
    assert.ok(Math.abs(image.matrix[4]! - alignmentShift - expected.imageX) < 0.1, `image x=${image.matrix[4]}, expected ${expected.imageX} + ${alignmentShift}`);
    assert.ok(Math.abs(image.matrix[5]! - expected.imageY) < 0.1);
    assert.equal(image.decodedRgba!.length, 80 * 40 * 4);
    assert.ok(image.decodedRgba!.every((value, i) => i % 4 !== 3 || value === 255));
    assert.equal(createHash("md5").update(image.decodedRgba!.filter((_, i) => i % 4 !== 3)).digest("hex"), expected.digest);
    assert.equal(glyphs.map(g => g.unicode).join(""), name.includes("compose") ? "سلام  After" : "سلامAfter");
    // Native coordinates cover every character, including the lam-alef cluster.
    // Exact device/bidi origins and quantized paint advances have independent
    // controls in docx-{body-origin,bidi-origin,body-font-advances}.test.ts.
    // originalGlyphX predates those paint rules; it is not a native baseline.
    // Space font classification remains a separate behavior.
    if (!name.includes("compose")) {
      assert.equal(glyphs.flatMap(g => [...g.unicode]).length, expected.glyphs.length);
      for (const glyph of glyphs) for (const character of glyph.unicode) {
        const target = expected.glyphs.find(g => g.text === character)!;
        assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.26, `${character}: x=${glyph.matrix[4]}, expected ${target.x}`);
        assert.equal(glyph.baselineY, target.y);
      }
    }
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const)
test(`distinct tracked pictures keep RTL visual order and their own spacing (${route})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const properties = (spacing: number) => `<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:spacing w:val="${spacing}"/></w:rPr>`;
  const picture = (id: string, spacing: number) => `<w:r>${properties(spacing)}<w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="304800" cy="152400"/><a:blip r:embed="${id}"/></wp:inline></w:drawing></w:r>`;
  const red = new Uint8Array([255, 0, 0, 255]), blue = new Uint8Array([0, 0, 255, 255]);
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:pPr><w:bidi/></w:pPr><w:r>${properties(40)}<w:t>سلام</w:t></w:r>${picture("red", 40)}${picture("blue", -20)}<w:r>${properties(40)}<w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="red" Target="media/red.png"/><Relationship Id="blue" Target="media/blue.png"/></Relationships>'),
    "word/media/red.png": encodePng({width: 1, height: 1, data: red.slice()}),
    "word/media/blue.png": encodePng({width: 1, height: 1, data: blue.slice()})
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const {images, glyphs} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(images.length, 2);
    const visual = [...images].sort((a, b) => a.matrix[4]! - b.matrix[4]!);
    assert.deepEqual(visual.map(image => image.decodedRgba), [blue, red]);
    for (const image of images) assert.deepEqual(image.matrix.slice(0, 4), [24, 0, 0, 12]);
    // Bundled hmtx advances plus tracking: five Latin gaps, two Arabic gaps.
    // Both 24pt pictures retain their advances; only their paint origins track.
    const afterWidth = 4325 * 12 / 2048 + 10;
    const lineWidth = afterWidth + 48 + 4206 * 12 / 2048 + 4;
    const left = 90 + (432 * 20 + 1 - Math.round(lineWidth * 20)) / 20;
    assert.ok(Math.abs(visual[1]!.matrix[4]! - (left + afterWidth + 24 - 2)) < 0.00001);
    assert.ok(Math.abs(visual[0]!.matrix[4]! - (left + afterWidth + 1)) < 0.00001);
    assert.ok(Math.abs(visual[1]!.matrix[4]! - visual[0]!.matrix[4]! - 21) < 0.00001);
    assert.equal(glyphs.map(g => g.unicode).join(""), "سلامAfter");
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const direction of ["rtl", "ltr"] as const)
for (const characterSpacing of [0, 20, 40, -20])
test(`image tracking preserves paragraph metrics and text: ${direction} ${characterSpacing}`, () => {
  const text = "سلام\ufffcAfter", image = {width: 24, height: 12, margins: {left: 3, right: 5}};
  const base = {bold: false, italic: false, size: 12, characterSpacing};
  const styles = [{...base, start: 0, length: 8}, {...base, start: 8, length: 3, image}, {...base, start: 11, length: 5}];
  const signal = new AbortController().signal;
  const shaped = docxBidiText(text, styles, false, signal, direction)!;
  const untracked = docxBidiText(text, styles.map(style => "image" in style ? {...style, characterSpacing: 0} : style), false, signal, direction)!;
  const line = shaped.line(0, 16), original = untracked.line(0, 16);
  assert.equal(line.width, original.width);
  assert.deepEqual(line.glyphs, original.glyphs);
  assert.equal(shaped.widthAt(8), 32);
  assert.equal(line.images[0]!.advance, 32);
  assert.equal(line.images[0]!.x - original.images[0]!.x, direction === "rtl" && characterSpacing ? -characterSpacing / 20 : 0);
});
