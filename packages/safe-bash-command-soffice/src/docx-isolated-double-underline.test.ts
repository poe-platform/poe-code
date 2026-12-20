import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
const run = (text: string, family: string, underline: string, color = "000000") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/><w:u w:val="${underline}"/><w:color w:val="${color}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

async function convert(body: string, route: Route) {
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440"/></w:sectPr></w:body></w:document>`)
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const output = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...output}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...output});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Matbee LibreOffice WASM 2.7.2: isolated and uniform words use the same
// font-layout span, rounded at 1/120pt before truncation to the 1/10pt device.
const references = [
  ["Arial", [10.6, 33.3, 69.9], [0.9, 2.2], 0.4],
  ["Times New Roman", [13.3, 30, 65.3], [1, 2.3], 0.4],
  ["Courier New", [28.8, 36, 50.4], [1.4, 2.9], 0.5]
] as const;
for (const route of ["command", "sync"] as const)
for (const [family, widths, offsets, thickness] of references)
for (const [wordIndex, word] of ["iiii", "nnnnn", "mmmmmmm"].entries())
for (const mode of ["uniform", "prefix", "suffix", "gap"] as const)
it(`aligns ${family} ${word} ${mode} double underlines with text (${route})`, async () => {
  const portions: [string, boolean][] = mode === "prefix" ? [["xxxx ", false], [word, true]]
    : mode === "suffix" ? [[word, true], [" xxxx", false]] : mode === "gap" ? [[word, true], [" ", false], [word, true]] : [[word, true]];
  const body = portions.map(([text, underline]) => run(text, family, underline ? "double" : "none")).join("");
  const actual = await convert(body, route);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), portions.map(([text]) => text).join(""));

  const single = await convert(portions.map(([text, underline]) => run(text, family, underline ? "single" : "none")).join(""), route);
  assert.deepEqual(actual.glyphs, single.glyphs, "decoration preserves every glyph record");
  assert.equal(actual.paths.length, mode === "gap" ? 4 : 2);
  let glyphIndex = 0, pathIndex = 0;
  for (const [text, underline] of portions) {
    if (underline) for (const offset of offsets) {
      const glyph = actual.glyphs[glyphIndex]!;
      const path = actual.paths[pathIndex++]!, [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - glyph.matrix[4]) < 1e-6, `stroke ${start.x} must start at text paint ${glyph.matrix[4]}`);
      assert.ok(Math.abs(end.x - start.x - widths[wordIndex]!) < 1e-6, `layout span ${end.x - start.x} must equal ${widths[wordIndex]}`);
      assert.ok(Math.abs(glyph.baselineY - start.y - offset) < 1e-6);
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, glyph.baselineY]);
      assert.equal(path.strokeWidth, thickness);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
    glyphIndex += text.length;
  }
});

// Embedded Liberation Sans hmtx at 12pt: iii = 7.998046875pt and m =
// 9.99609375pt. Rounding the cumulative layout before device truncation
// yields 8pt and 10pt; truncating the raw width would lose a device pixel.
for (const route of ["command", "sync"] as const)
for (const [word, width] of [["iii", 8], ["m", 10]] as const)
it(`rounds the cumulative isolated ${word} layout before device conversion (${route})`, async () => {
  const actual = await convert(run("plain ", "Arial", "none") + run(word, "Arial", "double"), route);
  assert.equal(actual.paths.length, 2);
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - width) < 1e-6);
  }
});

for (const route of ["command", "sync"] as const)
it(`preserves the logical origin of common mixed-color double underlines (${route})`, async () => {
  const body = run("xxxx ", "Courier New", "none") + run("iiii", "Courier New", "double") + run("nnnnn", "Courier New", "double", "CC0000");
  const actual = await convert(body, route);
  assert.equal(actual.paths.length, route === "sync" ? 18 : 4);
  for (const [index, path] of actual.paths.entries()) {
    const start = path.segments[0]!;
    assert.ok(start.kind === "move");
    assert.ok(Math.abs(start.x - actual.glyphs[route === "sync" ? 5 + Math.floor(index / 2) : index < 2 ? 5 : 9]!.matrix[4] + 0.1) < 1e-6);
    assert.deepEqual(path.strokeColor, index < (route === "sync" ? 8 : 2) ? {r: 0, g: 0, b: 0} : {r: 0.8, g: 0, b: 0});
  }
});

for (const route of ["file", "async"] as const)
it(`aligns isolated double underlines through ${route}`, async () => {
  const body = run("iiii", "Arial", "double") + run(" ", "Arial", "none") + run("nnnnn", "Arial", "double");
  const actual = await convert(body, route), retained = await convert(body, "command");
  assert.deepEqual(actual.paths, retained.paths);
  assert.deepEqual(actual.glyphs, retained.glyphs);
});
