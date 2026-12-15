import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

async function convert(body: string, route: "command" | "sync") {
  // Explicit defaults retain the unkerned layout used by the recorded controls.
  const input = createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgMar w:left="1800"/></w:sectPr></w:body></w:document>`)});
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

const run = (text: string, family: string, underline = "single", properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/><w:u w:val="${underline}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Single continuous device spans recorded from Matbee LibreOffice WASM 2.7.2.
const references = [["Arial", [58, 61.3, 89.3, 89.3]], ["Times New Roman", [55.6, 58.6, 84.6, 84.6]], ["Courier New", [86.4, 93.6, 129.6, 129.6]]] as const;
for (const route of ["command", "sync"] as const) for (const [family, widths] of references)
for (const [index, fragments] of [["Visible text"], ["Visible  text"], ["Visible small text"], ["Visible ", "small", " text"]].entries())
it(`joins ${family} single underline fragments ${index} (${route})`, async () => {
  const body = (underline: string) => `<w:p>${fragments.map(text => run(text, family, underline)).join("")}</w:p>`;
  const actual = await convert(body("single"), route), plain = await convert(body("none"), route);
  const glyphs = (display: typeof actual) => display.glyphs.map(glyph => ({text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color, matrix: glyph.matrix.map(value => +value.toFixed(6))}));
  assert.deepEqual(glyphs(actual), glyphs(plain), "joining preserves glyphs and semantic extraction");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), fragments.join(""));
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.paths.length, 1, "words and ordinary spaces form one stroke");
  const path = actual.paths[0]!, [start, end] = path.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.equal(start.x, 90.1);
  assert.equal(start.y, end.y);
  assert.ok(Math.abs(end.x - start.x - widths[index]!) < 1e-6);
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
});

for (const route of ["command", "sync"] as const) for (const [family] of references)
it(`keeps ${family} underline gaps and color boundaries (${route})`, async () => {
  const gap = await convert(`<w:p>${run("Visible", family)}${run(" ", family, "none")}${run("text", family)}</w:p>`, route);
  assert.equal(gap.paths.length, 2);
  const gapEnd = gap.paths[0]!.segments[1]!, gapStart = gap.paths[1]!.segments[0]!;
  assert.ok(gapEnd.kind === "line" && gapStart.kind === "move" && gapEnd.x < gapStart.x);
  const colored = await convert(`<w:p>${run("Visible ", family)}${run("text", family, "single", '<w:color w:val="CC0000"/>')}</w:p>`, route);
  assert.equal(colored.paths.length, 2, "join black word and space, preserve the red boundary");
  assert.deepEqual(colored.paths.map(path => path.strokeColor), [{r: 0, g: 0, b: 0}, {r: 0.8, g: 0, b: 0}]);
  const origin = colored.paths[0]!.segments[0]!;
  assert.ok(origin.kind === "move");
  assert.equal(origin.x, 90, "mixed portions retain their common layout origin");
});

for (const route of ["command", "sync"] as const)
for (const boundary of ['<w:br/>', '<w:tab/>', '<w:rPr><w:position w:val="6"/></w:rPr>', '<w:rPr><w:sz w:val="48"/></w:rPr>', '<w:rPr><w:u w:val="dotted"/></w:rPr>'])
it(`keeps underline portions separate across ${boundary} (${route})`, async () => {
  const middle = boundary.startsWith("<w:rPr>") ? `<w:r>${boundary}<w:t>middle</w:t></w:r>` : `<w:r>${boundary}</w:r>`;
  const actual = await convert(`<w:p>${run("Visible ", "Arial")}${middle}${run("small text", "Arial")}</w:p>`, route);
  const singles = actual.paths.filter(path => !path.dashArray?.length);
  assert.equal(singles.length, 2);
  if (boundary === '<w:br/>') {
    const first = singles[0]!.segments[0]!, second = singles[1]!.segments[0]!;
    assert.ok(first.kind === "move" && second.kind === "move" && first.y !== second.y);
  }
});

for (const route of ["command", "sync"] as const)
for (const properties of [
  '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:position w:val="6"/><w:u w:val="single"/>',
  '<w:rFonts w:ascii="Arial"/><w:sz w:val="48"/><w:u w:val="single"/>',
  '<w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/><w:u w:val="single"/>',
  '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:u w:val="single" w:color="CC0000"/>'
])
it(`preserves single underline baseline, width, face and paint boundaries ${properties} (${route})`, async () => {
  const middle = `<w:r><w:rPr>${properties}</w:rPr><w:t>middle</w:t></w:r>`;
  const actual = await convert(`<w:p>${run("Visible ", "Arial")}${middle}${run(" small text", "Arial")}</w:p>`, route);
  assert.equal(actual.paths.length, 3);
  const [first, changed, last] = actual.paths;
  assert.deepEqual(first!.strokeColor, last!.strokeColor);
  assert.equal(first!.strokeWidth, last!.strokeWidth);
  const firstStart = first!.segments[0]!, changedStart = changed!.segments[0]!, lastStart = last!.segments[0]!;
  assert.ok(firstStart.kind === "move" && changedStart.kind === "move" && lastStart.kind === "move");
  assert.equal(firstStart.y, lastStart.y);
  if (properties.includes("position")) {
    const glyph = actual.glyphs.find(glyph => glyph.unicode === "m")!;
    assert.ok(changedStart.y > firstStart.y);
    assert.ok(Math.abs(glyph.baselineY - changedStart.y - 1.3) < 1e-6);
  }
  else if (properties.includes("color")) assert.deepEqual(changed!.strokeColor, {r: 0.8, g: 0, b: 0});
  else assert.equal(changed!.strokeWidth, properties.includes("Courier") ? 0.8 : 1.3);
});

for (const route of ["command", "sync"] as const)
it(`flushes joined single underlines at soft wraps (${route})`, async () => {
  const actual = await convert(`<w:p>${run("Visible small text ".repeat(12).trimEnd(), "Arial")}</w:p>`, route);
  const baselines = new Set(actual.glyphs.map(glyph => glyph.baselineY));
  assert.ok(baselines.size > 1);
  assert.equal(actual.paths.length, baselines.size, "one stroke per line, never across a wrap");
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line" && start.y === end.y);
    assert.ok([...baselines].some(baseline => Math.abs(baseline - start.y - 1.3) < 1e-6));
  }
});
