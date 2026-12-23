import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

function fixture(size: number, reverse: boolean, spacing: string, pageHeight = 792, filler = "") {
  const runs = ["Arial", "Courier New"].map((font, index) => `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>${index ? "DEEP" : "TALL"}</w:t></w:r>`);
  if (reverse) runs.reverse();
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${filler}<w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="${pageHeight * 20}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:style></w:styles>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:pPr>${spacing}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="${size * 2}"/></w:rPr><w:footnoteRef/></w:r>${runs.join("")}</w:p></w:footnote></w:footnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, mode: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Writer's rounded font boxes: Arial 8pt = 7.5 + 1.7; Courier 8pt = 6.65 + 2.4.
// At 24pt they are 22.55 + 5.1 and 20 + 7.2. Combining portions retains both maxima.
for (const mode of ["command", "sync"] as const) for (const reverse of [false, true])
for (const [size, natural, descent] of [[8, 9.9, 2.4], [24, 29.75, 7.2]] as const)
for (const [rule, spacing, height, baseline] of [
  ["natural", "", natural, descent],
  ["auto", '<w:spacing w:line="360" w:lineRule="auto"/>', natural, descent],
  ["exact", '<w:spacing w:line="400" w:lineRule="exact"/>', 20, 4],
  ["atLeast", '<w:spacing w:line="400" w:lineRule="atLeast"/>', Math.max(20, natural), descent]
] as const) it(`bounds ordinary mixed-font runs (${size}pt, ${rule}, reversed=${reverse}, ${mode})`, async () => {
  const pdf = await convert(fixture(size, reverse, spacing), mode);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  const rect = display.paths.flatMap(path => path.segments).find(segment => segment.kind === "rect");
  assert.ok(rect && rect.kind === "rect");
  // The 12pt default font adds the independently rounded 5.05pt separator gap.
  assert.ok(Math.abs(rect.y - (72 + height + 5.05)) < 0.025, `separator ${rect.y}`);
  const note = display.glyphs.slice(5);
  assert.equal(note.map(glyph => glyph.unicode).join(""), `1${reverse ? "DEEPTALL" : "TALLDEEP"}`);
  for (const glyph of note) {
    assert.ok(Math.abs(glyph.baselineY - (72 + baseline)) < 0.025, `baseline ${glyph.baselineY}`);
    assert.equal(glyph.fontSize, size);
  }
  assert.deepEqual(note.map(glyph => glyph.fontName), ["LiberationMono", ...Array(4).fill(reverse ? "LiberationMono" : "LiberationSans"), ...Array(4).fill(reverse ? "LiberationSans" : "LiberationMono")]);
});

for (const mode of ["command", "sync"] as const)
it(`reserves the full mixed-font footnote at a page boundary (${mode})`, async () => {
  const filler = '<w:p><w:pPr><w:spacing w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>';
  // Only 48.8pt remain after the filler: the old 13.8pt note box fit here,
  // but the full 14.85pt box plus body line and existing gaps requires 49.65pt.
  const pdf = await convert(fixture(12, false, "", 212.8, filler), mode);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).extractText().trim(), "Filler");
  const display = pdf.getPage(1).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body11TALLDEEP");
  const rule = display.paths.flatMap(path => path.segments).find(segment => segment.kind === "rect");
  assert.ok(rule && rule.kind === "rect");
  assert.ok(Math.min(...display.glyphs.slice(0, 5).map(glyph => glyph.bbox[1])) > rule.y + rule.height);
  assert.ok(Math.max(...display.glyphs.slice(5).map(glyph => glyph.bbox[3])) < rule.y);
});
