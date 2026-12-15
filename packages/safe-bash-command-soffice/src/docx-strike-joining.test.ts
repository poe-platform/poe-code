import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

async function convert(body: string, route: "command" | "sync") {
  // These recorded spans use ordinary unkerned layout, independently of application defaults.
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
    const page = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0);
    return page.evaluateDisplayList();
  } finally { await fs.destroy(); }
}

const run = (text: string, family: string, strike = "strike", properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/>${strike ? `<w:${strike}/>` : ""}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Recorded continuous spans from Matbee LibreOffice WASM 2.7.2.
const references = [["Arial", 58], ["Times New Roman", 55.6], ["Courier New", 86.4]] as const;
for (const route of ["command", "sync"] as const) for (const [family, width] of references)
for (const strike of ["strike", "dstrike"]) for (const fragments of [["Visible text"], ["Visible ", "text"]])
it(`joins ${family} ${strike} across ${fragments.length} XML runs (${route})`, async () => {
  const body = (kind: string) => `<w:p>${fragments.map(text => run(text, family, kind)).join("")}</w:p>`;
  const actual = await convert(body(strike), route), plain = await convert(body(""), route);
  const glyphs = (display: typeof actual) => display.glyphs.map(glyph => ({text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color, matrix: glyph.matrix.map(value => +value.toFixed(6))}));
  assert.deepEqual(glyphs(actual), glyphs(plain));
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Visible text");
  assert.equal(plain.paths.length, 0);
  assert.equal(actual.paths.length, strike === "strike" ? 1 : 2);
  assert.deepEqual(actual.operations!.map(operation => operation.kind), [...Array<string>(12).fill("glyph"), ...Array<string>(strike === "strike" ? 1 : 2).fill("path")], "paint the complete foreground before its strike");
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.x, 90.1);
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(end.x - start.x - width) < 1e-6);
  }
});

for (const route of ["command", "sync"] as const) for (const [family] of references)
for (const strike of ["strike", "dstrike"])
it(`preserves ${family} ${strike} gaps and colors (${route})`, async () => {
  const count = strike === "strike" ? 1 : 2;
  const gap = await convert(`<w:p>${run("Visible", family, strike)}${run(" ", family, "")}${run("text", family, strike)}</w:p>`, route);
  assert.equal(gap.paths.length, count * 2);
  const gapEnd = gap.paths[0]!.segments[1]!, gapStart = gap.paths[count]!.segments[0]!;
  assert.ok(gapEnd.kind === "line" && gapStart.kind === "move" && gapEnd.x < gapStart.x);
  const colored = await convert(`<w:p>${run("Visible ", family, strike)}${run("text", family, strike, '<w:color w:val="CC0000"/>')}</w:p>`, route);
  assert.equal(colored.paths.length, count * 2);
  assert.deepEqual(colored.paths.map(path => path.strokeColor), [...Array.from({length: count}, () => ({r: 0, g: 0, b: 0})), ...Array.from({length: count}, () => ({r: 0.8, g: 0, b: 0}))]);
});

for (const route of ["command", "sync"] as const) for (const strike of ["strike", "dstrike"])
for (const boundary of ['<w:br/>', '<w:tab/>', '<w:rPr><w:strike/><w:position w:val="6"/></w:rPr>', '<w:rPr><w:dstrike/><w:sz w:val="48"/></w:rPr>', '<w:rPr><w:strike/><w:b/></w:rPr>'])
it(`separates ${strike} across ${boundary} (${route})`, async () => {
  const middle = boundary.startsWith("<w:rPr>") ? `<w:r>${boundary}<w:t>middle</w:t></w:r>` : `<w:r>${boundary}</w:r>`;
  const actual = await convert(`<w:p>${run("Visible text", "Arial", strike)}${middle}${run("small text", "Arial", strike)}</w:p>`, route);
  assert.equal(actual.paths.length, (strike === "strike" ? 2 : 4) + (boundary.includes("dstrike") ? 2 : boundary.includes("strike") ? 1 : 0));
});

for (const route of ["command", "sync"] as const) for (const strike of ["strike", "dstrike"])
it(`flushes ${strike} at soft wraps (${route})`, async () => {
  const actual = await convert(`<w:p>${run("Visible small text ".repeat(12).trimEnd(), "Arial", strike)}</w:p>`, route);
  const baselines = new Set(actual.glyphs.map(glyph => glyph.baselineY));
  assert.ok(baselines.size > 1);
  assert.equal(actual.paths.length, baselines.size * (strike === "strike" ? 1 : 2));
});
