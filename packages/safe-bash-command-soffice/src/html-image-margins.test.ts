import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Compact recorded LibreOffice 24.8.8.0 WASM output via
// @matbee/libreoffice-converter 2.7.2; no native reference tool runs in tests.
const cases: {name: string; html: string; image: number[]; before: number[]; after: number[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-image-margins.json", import.meta.url), "utf8"));

for (const route of ["command", "sync"] as const)
for (const expected of cases) it(`preserves HTML image margins: ${expected.name} (${route})`, async () => {
  const input = new TextEncoder().encode(expected.html);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.html", input]]);
  await writeFuseFile(fs, "/doc.html", input);
  const args = ["--headless", "--convert-to", "pdf", "/doc.html"];
  let stderr = "";
  const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(route === "sync" ? files.get("/doc.html") : await readFuseFile(fs, "/doc.html"), input);
  const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
  assert.equal(pdf.pageCount, 1);
  const {glyphs, images} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "BeforeAfter");
  assert.equal(images.length, 1);
  const image = images[0]!;
  assert.deepEqual([image.width, image.height], [80, 40]);
  assert.deepEqual(image.matrix.slice(0, 4), [60, 0, 0, 30]);
  const source = parseHtmlBlocks(expected.html, true).flatMap(block => block.styles ?? []).find(style => style.image)!.image!;
  assert.deepEqual(image.decodedRgba, decodePngImage(source.bytes).data);
  const bbox = [image.matrix[4], 792 - image.matrix[5] - 30, image.matrix[4] + 60, 792 - image.matrix[5]];
  for (const [index, value] of bbox.entries()) assert.ok(Math.abs(value - expected.image[index]!) < 0.12, `image bbox: ${bbox}, expected ${expected.image}`);
  for (const [letter, position] of [["B", expected.before], ["A", expected.after]] as const) {
    const glyph = glyphs.find(glyph => glyph.unicode === letter)!;
    assert.ok(Math.abs(glyph.matrix[4] - position[0]!) < 0.12, `${letter} x: ${glyph.matrix[4]}, expected ${position[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - position[1]!) < 0.12, `${letter} baseline: ${792 - glyph.baselineY}, expected ${position[1]}`);
  }
});

const original = cases.find(test => test.name === "zero")!.html;
for (const [css, sides] of [
  ["", [0, 0, 0, 0]],
  ["margin:0", [0, 0, 0, 0]],
  ["margin:6pt", [6, 6, 6, 6]],
  ["margin:3pt 6pt", [3, 6, 3, 6]],
  ["margin:3pt 6pt 9pt", [3, 6, 9, 6]],
  ["margin:3pt 6pt 9pt 12pt", [3, 6, 9, 12]],
  ["margin:6pt;margin-left:12pt", [6, 6, 6, 12]],
  ["margin-left:12pt!important;margin:6pt", [6, 6, 6, 12]],
  ["margin:6pt!important;margin-left:12pt", [6, 6, 6, 6]],
  ["margin:6pt!important;margin-left:12pt!important", [6, 6, 6, 12]],
  ["MARGIN:/* spacing */1PC 16PX 0.5IN 25.4MM", [12, 12, 36, 72]],
  ["margin:6pt;margin:-1pt;margin-left:50%;margin-top:auto;margin-right:2em;margin-bottom:1e999pt", [6, 6, 6, 6]],
  ["margin:6pt;margin:1pt 2pt 3pt 4pt 5pt;margin-left:1pt 2pt;margin-top:2147483647in", [6, 6, 6, 6]],
] as const) it(`parses image spacing without inheritance or pixel changes: ${css || "default"}`, () => {
  const html = original.replace('style="margin:0"', `width="160" height="80" style="${css};width:120px"`)
    .replace('font-family:Arial;', 'margin:72pt;font-family:Arial;');
  const image = parseHtmlBlocks(html, true).flatMap(block => block.styles ?? []).find(style => style.image)!.image!;
  assert.deepEqual([image.margins?.top ?? 0, image.margins?.right ?? 0, image.margins?.bottom ?? 0, image.margins?.left ?? 0], sides);
  assert.deepEqual([image.width, image.height], [90, 60]);
  const source = parseHtmlBlocks(original, true).flatMap(block => block.styles ?? []).find(style => style.image)!.image!;
  assert.deepEqual(image.bytes, source.bytes);
});

for (const css of ["margin:6pt", "margin:3pt 6pt", "margin:3pt 6pt 9pt", "margin:3pt 6pt 9pt 12pt"])
it(`preserves explicit sizes and inline line metrics for ${css}`, () => {
  const inline = cases.find(test => test.name === "inline-top")!.html;
  const displays = ["margin:0", css].map(style => {
    const input = new TextEncoder().encode(inline.replace('style="margin-top:12pt"', `width="160" height="80" style="${style}"`));
    const files = new Map([["/doc.html", input]]);
    assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/doc.html"], files).exitCode, 0);
    assert.deepEqual(files.get("/doc.html"), input);
    return PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList();
  });
  const [base, spaced] = displays;
  const values = css.slice("margin:".length).split(" ").map(value => Number.parseFloat(value));
  const [top, right = top, bottom = top, left = right] = values;
  const picture = spaced!.images[0]!, control = base!.images[0]!;
  assert.deepEqual(picture.matrix.slice(0, 4), [120, 0, 0, 60]);
  assert.deepEqual(picture.decodedRgba, control.decodedRgba);
  assert.ok(Math.abs(picture.matrix[4] - control.matrix[4] - left!) < 0.01);
  assert.ok(Math.abs(picture.matrix[5] - control.matrix[5] + top!) < 0.01);
  for (const letter of ["B", "A"]) {
    const glyph = spaced!.glyphs.find(glyph => glyph.unicode === letter)!;
    const original = base!.glyphs.find(glyph => glyph.unicode === letter)!;
    assert.ok(Math.abs(glyph.baselineY - original.baselineY + top! + bottom!) < 0.01);
    assert.ok(Math.abs(glyph.matrix[4] - original.matrix[4] - (letter === "A" ? left! + right! : 0)) < 0.01);
  }
});

it("includes the right image margin when wrapping following inline text", () => {
  const inline = cases.find(test => test.name === "inline-right")!.html;
  const displays = [0, 30].map(right => {
    const input = new TextEncoder().encode(inline.replace("margin-right:12pt", `margin-right:${right}pt`)
      .replace("<p>", '<p style="margin-right:390pt">'));
    const files = new Map([["/doc.html", input]]);
    assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/doc.html"], files).exitCode, 0);
    return PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList();
  });
  const [base, spaced] = displays;
  assert.deepEqual(spaced!.images[0]!.matrix, base!.images[0]!.matrix);
  const before = spaced!.glyphs.find(glyph => glyph.unicode === "B")!;
  const after = spaced!.glyphs.find(glyph => glyph.unicode === "A")!;
  assert.ok(after.baselineY < before.baselineY);
  assert.equal(after.matrix[4], before.matrix[4]);
  assert.equal(base!.glyphs.find(glyph => glyph.unicode === "A")!.baselineY, before.baselineY);
});
