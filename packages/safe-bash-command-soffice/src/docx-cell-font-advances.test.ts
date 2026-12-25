import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-cell-font-advances/wasm.json" with {type: "json"};

const base = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-cell-font-advances/base.docx", import.meta.url))));
import geometry from "./fixtures/docx-cell-font-advances/geometry.json" with {type: "json"};
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
function close(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) < 0.00004, `${label}: ${actual}, expected ${expected}`);
}
function input(runs: string, location = "cell", width = 2400) {
  const paragraph = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:bidi w:val="0"/><w:jc w:val="left"/>${location === "body" ? '<w:ind w:left="100" w:right="100"/>' : ""}</w:pPr>${runs}</w:p>`;
  const body = location === "body" ? paragraph : `<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="${width}"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/><w:tcMar>${["left", "right", "top", "bottom"].map(side => `<w:${side} w:type="dxa" w:w="100"/>`).join("")}</w:tcMar></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl><w:p/>`;
  return createStoredZipArchive({...base, "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`)});
}
function run(text: string, family: string, size: number, properties = "") {
  return `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
}
// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Relative origins isolate glyph advances from formatting-portion boundaries.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of route === "command" || route === "sync" ? reference : reference.filter(sample => sample.location === "cell" && sample.char === "t" && sample.size === 11))
it(`paints ${sample.location} ${sample.family} ${sample.char} ${sample.size} with embedded advances (${route})`, async () => {
  const family = {arial: "Arial", times: "Times New Roman", courier: "Courier New"}[sample.family as "arial" | "times" | "courier"];
  const {glyphs} = await convert(input(run(sample.char.repeat(8), family, sample.size), sample.location), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.char.repeat(8));
  close(glyphs[0]!.matrix[4], sample.origin[0]!, "unchanged first origin");
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font); assert.equal(glyph.fontSize, sample.size);
    close(792 - glyph.baselineY, sample.origin[1]!, "unchanged baseline");
    close(glyph.matrix[4] - glyphs[0]!.matrix[4], sample.relative[index]!, "relative glyph origin");
  }
});

// Independent hmtx readings at 2048 UPEM for t/f/a; layout keeps its old widths.
const faces = [
  {family: "Arial", style: "Regular", units: [569, 569, 1139]},
  {family: "Arial", style: "Bold", units: [682, 682, 1139]},
  {family: "Arial", style: "Italic", units: [569, 569, 1139]},
  {family: "Arial", style: "BoldItalic", units: [682, 682, 1139]},
  {family: "Times New Roman", style: "Regular", units: [569, 682, 909]},
  {family: "Times New Roman", style: "Bold", units: [682, 682, 1024]},
  {family: "Times New Roman", style: "Italic", units: [569, 569, 1024]},
  {family: "Times New Roman", style: "BoldItalic", units: [569, 682, 1024]}
];
function mixed(effect = "", tracked = false) {
  return input(faces.map((face, index) => run("tfa", face.family, index % 2 ? 18 : 9,
    `${face.style.includes("Bold") ? "<w:b/>" : ""}${face.style.includes("Italic") ? "<w:i/>" : ""}<w:w w:val="${index % 2 ? 125 : 80}"/>${tracked ? '<w:spacing w:val="20"/>' : ""}${effect ? `<w:${effect}/>` : ""}<w:u w:val="single"/><w:strike/><w:highlight w:val="yellow"/>`)).join(""), "cell", 1400);
}
for (const route of ["sync", "command"] as const)
for (const tracked of [false, true])
it(`preserves cell layout and decoration geometry across face, size and scale changes (${route}, tracked=${tracked})`, async () => {
  const {glyphs, paths} = await convert(mixed("", tracked), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "tfa".repeat(faces.length));
  // Layout preservation record; strike origins include the native-qualified 0.1pt text offset.
  const expected = geometry[`${route}-${tracked}`];
  assert.equal(paths.length, expected.paths.length);
  for (const [index, glyph] of glyphs.entries()) {
    const face = faces[Math.floor(index / 3)]!, size = Math.floor(index / 3) % 2 ? 18 : 9, scale = size === 18 ? 1.25 : 0.8;
    const width = Math.trunc(face.units[index % 3]! * 1000 / 2048) * size / 1000;
    close(glyph.advanceWidth, width * scale, "embedded glyph width");
    close(glyph.baselineY, expected.baselines[index]!, "wrap and paragraph baseline");
    if (index % 3 === 0 || glyph.baselineY !== glyphs[index - 1]!.baselineY) close(glyph.matrix[4], expected.origins[index]!, "portion and line origin");
    else {
      const previous = glyphs[index - 1]!;
      const spacing = tracked ? Math.trunc(1000 / size) * size / 1000 : 0;
      assert.ok(Math.abs(glyph.matrix[4] - previous.matrix[4] - previous.advanceWidth - spacing) <= size * scale / 1000 + 0.00004, "scaled relative advance stays within one PDF text unit");
    }
  }
  for (const [index, path] of paths.entries()) {
    assert.equal(path.segments.length, expected.paths[index]!.length);
    for (const [part, segment] of path.segments.entries()) for (const [key, value] of Object.entries(segment)) {
      const recorded = (expected.paths[index]![part] as Record<string, unknown>)[key];
      if (typeof value === "number") close(value, recorded as number, "cell and decoration geometry");
      else assert.equal(value, recorded);
    }
  }
});

for (const route of ["sync", "command"] as const)
for (const effect of ["shadow", "emboss", "imprint"])
it(`keeps cell ${effect} aligned with embedded glyph advances (${route})`, async () => {
  const {glyphs, paths} = await convert(input(run("tttttttt", "Arial", 11, `<w:${effect}/>`)), route);
  const foreground = glyphs.filter(g => g.actualText !== ""), shadows = glyphs.filter(g => g.actualText === "");
  assert.equal(foreground.length, 8);
  assert.equal(shadows.length, 8);
  assert.equal(paths.length, 0);
  assert.equal(glyphs.map(g => g.actualText ?? g.unicode).join(""), "tttttttt", "one semantic copy");
  // Recorded 11pt Arial shadow: 0.5pt right/down, with the same embedded advances.
  const offset = effect === "shadow" ? 0.5 : effect === "imprint" ? -0.3 : 0.3;
  for (let index = 0; index < 8; index++) {
    const glyph = foreground[index]!, shadow = shadows[index]!;
    close(glyph.matrix[4] - foreground[0]!.matrix[4], index * 3.047, "foreground advance");
    close(shadow.matrix[4] - shadows[0]!.matrix[4], index * 3.047, "shadow follows foreground");
    close(glyph.matrix[4], 95.1 + index * 3.047, "foreground origin");
    close(glyph.baselineY, 704.7, "foreground baseline");
    close(shadow.matrix[4] - glyph.matrix[4], offset, "shadow horizontal offset");
    close(shadow.baselineY - glyph.baselineY, -offset, "shadow vertical offset");
    for (const painted of [glyph, shadow]) {
      assert.equal(painted.unicode, "t");
      assert.equal(painted.fontName, "LiberationSans");
      assert.equal(painted.fontSize, 11);
      close(painted.advanceWidth, 3.047, "embedded glyph width");
    }
    assert.deepEqual(shadow.matrix.slice(0, 4), glyph.matrix.slice(0, 4));
    assert.ok(glyphs.indexOf(shadow) < glyphs.indexOf(glyph), "shadow paints before foreground");
  }
});
