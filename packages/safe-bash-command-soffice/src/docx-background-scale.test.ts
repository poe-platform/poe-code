import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-background-scale/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route = "command") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const output = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: output})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: output});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "async" || route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
// The supplied body and endnote inputs use Arial 12pt; reference tools never run here.
for (const sample of measurements) it(`preserves background glyph scaling: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-background-scale/${sample.name}.docx`, import.meta.url)));
  const page = await convert(input), glyphs = page.glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
  const scale = sample.name.endsWith("50") && !sample.name.endsWith("150") ? 0.5 : sample.name.endsWith("150") ? 1.5 : 1;
  const first = glyphs.findIndex(g => g.unicode === "H"), last = glyphs.map(g => g.unicode).lastIndexOf("H");
  const anchor = glyphs[first]!, origin = sample.origins[first]!;
  for (const [index, glyph] of glyphs.entries()) {
    const target = index >= first && index <= last;
    assert.ok(Math.abs(glyph.matrix[0] - (target ? scale : 1)) < 1e-9, `glyph ${index} horizontal transform`);
    assert.ok(Math.abs(glyph.matrix[3] - 1) < 1e-9, `glyph ${index} vertical transform`);
    if (target) assert.ok(Math.abs(glyph.fontSize / glyph.matrix[0] - 12) < 1e-9, "12pt vertical glyph size");
    // Keep the existing sub-point Arial space rounding and note-marker differences out of this fix.
    const expected = sample.origins[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - anchor.matrix[4] - expected[0]! + origin[0]!) < 0.3, `glyph ${index} reference x`);
    assert.ok(Math.abs(glyph.baselineY - anchor.baselineY + expected[1]! - origin[1]!) < 0.06, `glyph ${index} reference baseline`);
  }
  assert.ok(Math.abs(glyphs[first + 1]!.matrix[4] - anchor.matrix[4] - 8.664 * scale) < 0.001, "scaled HH advance");
  const backgrounds = page.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0);
  if (sample.name.includes("-none-")) { assert.equal(backgrounds.length, 0); return; }
  assert.ok(backgrounds.length > 0);
  const rects = backgrounds.flatMap(p => p.segments.flatMap(s => s.kind === "rect" ? [s] : [])).sort((a, b) => a.x - b.x);
  assert.equal(rects.length, backgrounds.length);
  // LTR body and endnote glyphs paint 0.1pt after the layout origin.
  const layoutOrigin = anchor.matrix[4] - 0.1;
  const body = !sample.name.includes("endnote");
  let right = body ? Math.ceil(Math.round(layoutOrigin * 20) / 2) / 10 : layoutOrigin;
  for (const rect of rects) {
    assert.ok(Math.abs(rect.x - right) < 0.06, `left ${rect.x}, expected ${right}, origin ${layoutOrigin}`);
    assert.ok(Math.abs(rect.height - 13.75) < 0.001, "unchanged background height");
    assert.ok(Math.abs(rect.y - anchor.baselineY + 2.55) < 0.06, "unchanged background baseline");
    right = rect.x + rect.width;
  }
  // The body portion uses the original 2048-UPEM hmtx (H=1479, space=569),
  // independently of the integer PDF widths. Allow one twip for device-grid rounding.
  const width = sample.name.includes("endnote") ? 37.992 : (4 * 1479 + 569) * 12 / 2048;
  const expectedRight = body ? (Math.floor((Math.round(layoutOrigin * 20) + Math.round(width * scale * 20) - 1) / 2) * 2 + 1) / 20 : layoutOrigin + width * scale;
  assert.ok(Math.abs(right - expectedRight) < 0.06, "background retains scaled portion width on its paint grid");
  assert.ok(Math.abs(right - layoutOrigin - sample.origins[last + 1]![0]! + origin[0]!) < 0.06, "background span matches recorded WASM portion");
  assert.ok(Math.abs(right + 0.1 - glyphs[last + 1]!.matrix[4]) < (body ? 0.1 : 0.06), "background ends before the unscaled neighbor");
  const entries = readZipArchiveEntries(input);
  for (const path of ["word/document.xml", "word/endnotes.xml"]) {
    const bytes = entries.get(path);
    if (bytes) entries.set(path, new TextEncoder().encode(new TextDecoder().decode(bytes)
      .replaceAll('<w:shd w:val="clear" w:fill="FFFF00" w:color="0000FF"/>', "")
      .replaceAll('<w:highlight w:val="yellow"/>', "")));
  }
  const plain = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.equal(page.glyphs.length, plain.glyphs.length);
  page.glyphs.forEach((glyph, index) => {
    const expected = plain.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color], [expected.unicode, expected.fontName, expected.fontSize, expected.color]);
    const geometry = [...glyph.matrix, ...glyph.bbox, glyph.advanceWidth], control = [...expected.matrix, ...expected.bbox, expected.advanceWidth];
    geometry.forEach((value, coordinate) => assert.ok(Math.abs(value - control[coordinate]!) < 1e-9, `glyph ${index} geometry ${coordinate}`));
  });
  assert.deepEqual(page.paths.filter(p => !backgrounds.includes(p)), plain.paths, "other paint is unchanged");
});

for (const route of ["file", "async", "sync"] as const)
for (const name of ["shading-scale-next-highlight-scale-50", "shading-context-expanded-endnote-scale150"])
it(`preserves scaled backgrounds through ${route}: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-background-scale/${name}.docx`, import.meta.url)));
  const page = await convert(input, route), target = page.glyphs.filter(g => g.unicode === "H"), scale = name.endsWith("150") ? 1.5 : 0.5;
  assert.equal(target.length, 4);
  assert.ok(target.every(g => Math.abs(g.matrix[0] - scale) < 1e-9 && g.matrix[3] === 1));
  assert.ok(Math.abs(target[1]!.matrix[4] - target[0]!.matrix[4] - 8.664 * scale) < 0.001);
});

for (const background of ['<w:highlight w:val="yellow"/>', '<w:shd w:val="clear" w:fill="FFFF00"/>'])
it(`keeps scaled wrapping unchanged with ${background}`, async () => {
  const fixture = (paint: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:w w:val="150"/>${paint}</w:rPr><w:t>${"HH HH ".repeat(40)}After</w:t></w:r></w:p></w:body></w:document>`)});
  const page = await convert(fixture(background)), plain = await convert(fixture(""));
  assert.ok(new Set(plain.glyphs.map(g => g.baselineY)).size > 1, "control wraps across lines");
  assert.equal(page.glyphs.map(g => g.unicode).join(""), plain.glyphs.map(g => g.unicode).join(""));
  page.glyphs.forEach((glyph, index) => {
    const expected = plain.glyphs[index]!;
    glyph.matrix.forEach((value, coordinate) => assert.ok(Math.abs(value - expected.matrix[coordinate]!) < 1e-9, `wrapped glyph ${index} transform ${coordinate}`));
    assert.ok(Math.abs(glyph.advanceWidth - expected.advanceWidth) < 1e-9);
  });
});
