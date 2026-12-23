import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const properties = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/>';
const run = (text: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (name: string, complex = false) => complex
  ? `<w:r><w:rPr>${properties}</w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr>${properties}</w:rPr><w:instrText> ${name} </w:instrText></w:r>`
    + `<w:r><w:rPr>${properties}</w:rPr><w:fldChar w:fldCharType="separate"/></w:r>` + run("99") + `<w:r><w:rPr>${properties}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
  : `<w:fldSimple w:instr=" ${name} ">${run("99")}</w:fldSimple>`;
function fixture(body: string, format = "decimal", width = 8640) {
  const paragraph = (text: string, pageBreak = false) => `<w:p><w:pPr>${pageBreak ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${text}</w:p>`;
  return createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body>${paragraph(run("First"))}${paragraph(body, true)}${paragraph(run("Third"), true)}<w:sectPr><w:pgSz w:w="${width + 3600}" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/><w:pgNumType w:fmt="${format}"/></w:sectPr></w:body></w:document>`)
  });
}
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(),
      route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 3);
    return pdf.getPage(1).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Compact page-2 origins recorded from actual Matbee LibreOffice WASM 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0.
// PAGE=2, NUMPAGES=3; both literal controls have identical origins. The original
// three-page documents reduce to the explicit paragraph/run settings above.
const fieldX = [90.1, 95.65, 101.75, 107.3, 113.4, 118.95, 125.05, 130.6, 136.7, 142.25, 148.35, 153.9,
  160, 165.55, 171.65, 177.2, 183.3, 188.85, 194.95, 200.5, 206.6, 212.15, 218.25, 223.8];
const literalX = [90.1, 95.66, 101.76, 107.32, 113.42, 118.98, 125.08, 130.64, 136.74, 142.3, 148.4, 153.96,
  160.06, 165.62, 171.72, 177.28, 183.38, 188.94, 195.04, 200.6, 206.7, 212.26, 218.36, 223.92];
for (const route of ["command", "sync"] as const)
for (const [name, value] of [["PAGE", "2"], ["NUMPAGES", "3"]] as const)
for (const count of [1, 12])
for (const literal of [false, true])
test(`completed ${name} advances: ${count} ${literal ? "literal" : "live"} (${route})`, async () => {
  const glyphs = await convert(fixture(((literal ? run(value) : field(name)) + run("Z")).repeat(count)), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), (value + "Z").repeat(count));
  for (const [i, glyph] of glyphs.entries()) {
    const expected = (literal ? literalX : fieldX)[i]!;
    assert.ok(Math.abs(glyph.matrix[4] - expected) < 0.00002, `glyph ${i}: x=${glyph.matrix[4]}, expected ${expected}`);
    assert.ok(Math.abs(glyph.baselineY - 710.6) < 0.00002);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 10);
  }
});

for (const route of ["command", "sync"] as const)
for (const [format, value, total, advance] of [["decimal", "2", "3", 5.55], ["upperRoman", "II", "III", 5.55], ["lowerRoman", "ii", "iii", 4.45], ["upperLetter", "B", "C", 6.65]] as const)
test(`rounds the completed ${format} PAGE value once (${route})`, async () => {
  const glyphs = await convert(fixture(field("PAGE", true) + run("Z") + field("NUMPAGES") + run("Z"), format), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), value + "Z" + total + "Z");
  assert.ok(Math.abs(glyphs[value.length]!.matrix[4] - glyphs[0]!.matrix[4] - advance) < 0.00002, `advance ${glyphs[value.length]!.matrix[4] - glyphs[0]!.matrix[4]}, expected ${advance}`);
  // Painting a multi-character field keeps the same internal glyph origins and
  // widths as literal text; only its completed layout advance changes.
  const literal = await convert(fixture(run(value + "Z"), format), route);
  for (let i = 0; i < value.length; i++) {
    assert.ok(Math.abs(glyphs[i]!.matrix[4] - literal[i]!.matrix[4]) < 1e-9);
    assert.equal(glyphs[i]!.advanceWidth, literal[i]!.advanceWidth);
  }
});

for (const route of ["command", "sync"] as const)
for (const [name, value] of [["PAGE", "2"], ["NUMPAGES", "3"]] as const)
test(`keeps ${name} measurement and wrapping stable (${route})`, async () => {
  const body = (field(name) + run("Z ")).repeat(12);
  const glyphs = await convert(fixture(body, "decimal", 1000), route);
  const baselines = [...new Set(glyphs.map(g => g.baselineY))];
  const lines = baselines.map(y => glyphs.filter(g => g.baselineY === y && g.unicode !== " "));
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), Array(4).fill((value + "Z").repeat(3)));
  for (const line of lines) {
    assert.equal(line[0]!.matrix[4], 90.1);
    assert.ok(Math.abs(line[1]!.matrix[4] - 95.65) < 0.00002);
  }
  const literal = await convert(fixture(run((value + "Z ").repeat(12)), "decimal", 1000), route);
  assert.deepEqual(baselines.map(y => literal.filter(g => g.baselineY === y && g.unicode !== " ")).map(line => line.map(g => g.unicode).join("")),
    lines.map(line => line.map(g => g.unicode).join("")));
});

for (const route of ["command", "sync"] as const)
test(`completes a PAGE portion before a separator space (${route})`, async () => {
  const glyphs = await convert(fixture(field("PAGE") + run(" Z")), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "2 Z");
  assert.ok(Math.abs(glyphs[1]!.matrix[4] - 95.65) < 0.00002);
  const terminal = await convert(fixture(field("PAGE")), route);
  assert.equal(glyphs[0]!.matrix[4], terminal[0]!.matrix[4]);
  assert.equal(glyphs[0]!.advanceWidth, terminal[0]!.advanceWidth);
});
