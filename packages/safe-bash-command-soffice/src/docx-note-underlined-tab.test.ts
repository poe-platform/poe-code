import assert from "node:assert/strict";
import { it } from "node:test";
import { DocxStoryLines } from "./docx-stories.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

function fixture(kind: "footnote" | "endnote", underline: string, tabs = 1, isolated = false) {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  const tab = isolated
    ? `</w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="48"/><w:color w:val="0000FF"/>${underline}</w:rPr><w:tab/></w:r><w:r><w:rPr>${font}<w:color w:val="0000FF"/></w:rPr>`
    : '<w:tab/>'.repeat(tabs);
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t>Before</w:t></w:r><w:r><w:rPr>${font}<w:color w:val="0000FF"/>${isolated ? "" : underline}</w:rPr><w:t>MARKER</w:t>${tab}<w:t>AFTER</w:t></w:r><w:r><w:t>End</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Underlined"><w:rPr><w:u w:val="single"/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, mode: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

const glyphLayout = (value: Awaited<ReturnType<typeof convert>>) => value.glyphs.map(({unicode, matrix, advanceWidth, fontSize, color}) => ({unicode, matrix: matrix.map(value => Math.round(value * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontSize, color}));

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const [name, properties, painted, tabs] of [
  ["single", '<w:u w:val="single"/>', true, 1],
  ["inherited single", '<w:rStyle w:val="Underlined"/>', true, 1],
  ["consecutive", '<w:u w:val="single"/>', true, 2],
  ["plain", "", false, 1],
  ["explicit none", '<w:rStyle w:val="Underlined"/><w:u w:val="none"/>', false, 1]
] as const) it(`${kind} ${name} tab keeps exact underline coverage (${mode})`, async () => {
  const page = await convert(fixture(kind, properties, tabs), mode);
  const control = await convert(fixture(kind, "", tabs), mode);
  assert.deepEqual(glyphLayout(page), glyphLayout(control), "glyph origins, advances, labels and colors do not change");
  const blue = page.glyphs.filter(glyph => glyph.color.b === 1);
  assert.equal(blue.map(glyph => glyph.unicode).join(""), "MARKERAFTER");
  // Writer shifts LTR glyph paint by 0.1pt, leaving decorations at the layout origin.
  const start = blue[0]!.matrix[4] - 0.1, end = page.glyphs.at(-3)!.matrix[4] - 0.1;
  const tabStart = blue[5]!.matrix[4] + blue[5]!.advanceWidth, tabEnd = blue[6]!.matrix[4];
  assert.ok(tabEnd > tabStart + 1, "fixture has a visible tab advance");
  const strokes = page.paths.filter(path => path.strokeColor?.b === 1).map(path => {
    const [left, right] = path.segments;
    assert.ok(left?.kind === "move" && right?.kind === "line");
    assert.equal(left.y, right.y);
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, Arial 12pt.
    assert.ok(Math.abs(left.y - blue[0]!.baselineY + 1.3) < 0.002);
    assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.002);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    return [left.x, right.x];
  }).sort((a, b) => a[0]! - b[0]!);
  if (!painted) { assert.deepEqual(strokes, []); return; }
  assert.ok(strokes.length);
  let covered = start;
  for (const [left, right] of strokes) {
    assert.ok(Math.abs(left! - covered) < 0.002, `underline gap at ${covered}..${left}, tab ${tabStart}..${tabEnd}`);
    covered = right!;
  }
  assert.ok(Math.abs(covered - end) < 0.002, `underline ends at AFTER, before the plain adjacent run: ${covered} vs ${end}`);
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} isolated large underlined tab preserves surrounding line metrics (${mode})`, async () => {
  const page = await convert(fixture(kind, '<w:u w:val="single"/>', 1, true), mode);
  const control = await convert(fixture(kind, "", 1, true), mode);
  assert.deepEqual(glyphLayout(page), glyphLayout(control), "decoration-only tab does not change glyphs or note baselines");
  const blue = page.glyphs.filter(glyph => glyph.color.b === 1);
  const strokes = page.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(strokes.length, 1);
  // Compare layout boundaries with the normal-size underline. Summed PDF
  // glyph advances are quantized and do not retain the font's full precision.
  const normal = await convert(fixture(kind, '<w:u w:val="single"/>'), mode);
  const markerEnd = normal.paths.find(path => path.strokeColor?.b === 1)!.segments[1]!;
  assert.equal(markerEnd.kind, "line");
  const [start, end] = strokes[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(markerEnd.kind === "line" && Math.abs(start.x - markerEnd.x) < 0.002);
  assert.ok(Math.abs(end.x - blue[6]!.matrix[4] + 0.1) < 0.002);
});

it("keeps tab decoration runs bounded at the note line edge", () => {
  const lines = new DocxStoryLines(72, 100);
  lines.add("\t".repeat(1000), {underline: true, underlineTab: true});
  lines.endLine();
  assert.equal(lines.lines[0]!.runs.length, 2);
  assert.deepEqual(lines.lines[0]!.runs.map(run => "tabWidth" in run ? run.tabWidth : undefined), [36, 36]);
});
