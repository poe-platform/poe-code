import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
import measurements from "./fixtures/docx-note-outline/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded from LibreOffice WASM 24.8.8 (converter 2.7.2), not a native oracle.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.name.endsWith("-direct")))
it(`preserves ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-outline/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), sample.text.replaceAll(" ", ""));
  const hs = glyphs.filter(g => g.unicode === "H");
  assert.equal(hs.length, 4);
  for (const [index, glyph] of hs.entries()) {
    const expected = sample.hs[index]!;
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName.replaceAll("-", ""), expected.font.split("+").at(-1)!.replaceAll("-", ""));
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.3, `horizontal origin ${glyph.matrix[4]} expected ${expected.x}`);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.15, `baseline ${glyph.baselineY} expected ${expected.y}`);
    paint(glyph, expected.mode === 2);
  }
  for (const glyph of glyphs) if (glyph.unicode.trim() && glyph.unicode !== "H") paint(glyph, false);
  if ((route === "command" || route === "sync") && ["direct", "small", "plain"].some(variant => sample.name.endsWith(`-${variant}`))) {
    // Recorded WASM H stems: white interior with a dark edge when outlined;
    // ordinary controls fill the same stem black. Sample away from the crossbar.
    const glyph = hs[0]!, scale = 4, page = pdf.getPage(0);
    const x = Math.floor(glyph.matrix[4] * scale), y = Math.floor((page.height - glyph.baselineY - glyph.fontSize) * scale);
    const bitmap = page.renderToBitmap({scale, cropRect: {x, y, width: Math.ceil(glyph.fontSize * scale), height: Math.ceil(glyph.fontSize * scale)}});
    const row = Math.floor((page.height - glyph.baselineY - glyph.fontSize * 0.2) * scale) - y;
    const interior = Math.floor((glyph.matrix[4] + glyph.fontSize * 0.13) * scale) - x;
    const pixel = (column: number) => bitmap.data[(row * bitmap.width + column) * 4]!;
    assert.equal(pixel(interior), sample.hs[0]!.mode === 2 ? 255 : 0, "glyph interior pixel");
    const edge = Array.from({length: interior + 1}, (_, column) => pixel(column));
    assert.ok(Math.min(...edge) < 128, "foreground contour pixels");
  }
});
function paint(glyph: PdfPlacedGlyph, outlined: boolean, red = false) {
  assert.equal(glyph.renderMode ?? 0, outlined ? 2 : 0);
  assert.deepEqual(glyph.color, outlined ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
  if (outlined && glyph.unicode.trim()) {
    assert.ok(glyph.outline);
    assert.deepEqual(glyph.outline.fillColor, {r: 1, g: 1, b: 1});
    assert.deepEqual(glyph.outline.strokeColor, {r: red ? 0.8 : 0, g: 0, b: 0});
    assert.equal(glyph.outline.strokeWidth, 0.25);
  }
}

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", outline: boolean, properties = "") {
  const run = (text: string, effect = "") => `<w:r><w:rPr>${properties}${effect}</w:rPr><w:t>${text}</w:t></w:r>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:p><w:r><w:t>Following</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("AA")}${run("HH", outline ? '<w:outline/>' + (properties ? '<w:color w:val="CC0000"/>' : '') : '')}${run("ZZ")}${run("HH", outline ? '<w:rStyle w:val="Outline"/>' + (properties ? '<w:color w:val="CC0000"/>' : '') : '')}${run("ZZ", '<w:rStyle w:val="Outline"/><w:outline w:val="off"/>')}</w:p><w:p>${run("Next")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Outline"><w:name w:val="Outline"/><w:rPr><w:outline/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const properties of ["", '<w:spacing w:val="20"/><w:w w:val="150"/><w:position w:val="-6"/>'])
it(`${kind} outline preserves neighboring styles, geometry and foreground color (${route}, ${properties})`, async () => {
  const pdf = await convert(note(kind, true, properties), route), plain = await convert(note(kind, false, properties), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, control = plain.getPage(0).evaluateDisplayList().glyphs;
  const geometry = (glyph: PdfPlacedGlyph) => ({text: glyph.unicode, matrix: glyph.matrix.map((value, coordinate) => coordinate === 4 ? 0 : Math.round(value * 1e6) / 1e6), size: glyph.fontSize, font: glyph.fontName, width: Math.round(glyph.advanceWidth * 1e6) / 1e6});
  assert.deepEqual(glyphs.map(geometry), control.map(geometry));
  // Formatting portions round their horizontal paint origin on a 720-DPI grid.
  glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.matrix[4] - control[index]!.matrix[4]) <= 0.100001));
  if (!properties) {
    // LibreOffice WASM 24.8.8: formatting and named-style resets complete
    // separate portions on the twip grid, even when their effective paint agrees.
    for (const [actual, expected] of [
      [glyphs, [85.45, 101.434, 117.45, 134.778, 152.1, 166.74, 181.4, 198.728, 216.05, 230.69]],
      [control, [85.45, 101.434, 117.418, 134.746, 152.074, 166.714, 181.354, 198.682, 216.1, 230.74]]
    ] as const) {
      const letters = actual.filter(glyph => ["A", "H", "Z"].includes(glyph.unicode));
      assert.equal(letters.length, expected.length);
      assert.deepEqual(letters.map(glyph => Math.round((glyph.matrix[4] + (kind === "endnote" ? 8 : 0)) * 1000) / 1000), expected);
    }
  }

  for (const glyph of glyphs) paint(glyph, glyph.unicode === "H", Boolean(properties));
});
for (const kind of ["footnote", "endnote"] as const) for (const failure of ["output limit", "cancellation"] as const)
it(`${kind} outline preserves input and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = note(kind, true), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
