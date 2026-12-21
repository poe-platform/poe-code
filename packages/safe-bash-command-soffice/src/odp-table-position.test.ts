import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

async function convert(positions: number[][], extension = "odp") {
  const table = '<table:table><table:table-row><table:table-cell><text:p>A1</text:p></table:table-cell><table:table-cell><text:p>B1</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>A2</text:p></table:table-cell><table:table-cell><text:p>B2</text:p></table:table-cell></table:table-row></table:table>';
  const frames = positions.map(([x, y]) => `<draw:frame draw:style-name="Neutral" svg:x="${x}pt" svg:y="${y}pt" svg:width="240pt" svg:height="100pt">${table}</draw:frame>`).join("");
  const body = extension === "odp" ? `<office:presentation><draw:page>${frames}</draw:page></office:presentation>` : `<office:text>${table}${table}</office:text>`;
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:table="table" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style><style:default-style style:family="table-cell"><style:table-cell-properties fo:border="1pt solid #000000"/></style:default-style></office:automatic-styles><office:body>${body}</office:body></office:document-content>`)});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${extension}`, input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", `/input.${extension}`]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), input);
    const pdf = await PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

for (const [dx, dy] of [[144, 0], [0, 72], [144, 72]] as const) it(`moves all table glyphs and paint by ${dx}/${dy} points`, async () => {
  const control = await convert([[72, 72]]), shifted = await convert([[72 + dx, 72 + dy]]);
  assert.equal(control.glyphs.map(g => g.unicode).join(""), "A1B1A2B2");
  assert.deepEqual(shifted.glyphs.map(g => [g.unicode, Number((g.matrix[4] - dx).toFixed(6)), g.baselineY + dy, g.fontSize]), control.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY, g.fontSize]));
  assert.ok(control.paths.length > 0);
  assert.deepEqual(shifted.paths.map(p => p.segments.map(s => ({...s, ...("x" in s ? {x: Number((s.x - dx).toFixed(6)), y: Number((s.y + dy).toFixed(6))} : {})}))), control.paths.map(p => p.segments.map(s => ({...s, ...("x" in s ? {x: Number(s.x.toFixed(6)), y: Number(s.y.toFixed(6))} : {})}))));
});

it("anchors two tables independently, including below the normal flow margin", async () => {
  const first = await convert([[72, 72]]), second = await convert([[216, 760]]), both = await convert([[72, 72], [216, 760]]);
  const glyphs = (pdf: typeof both) => pdf.glyphs.map(g => [g.unicode, g.matrix, g.fontSize]);
  assert.deepEqual(glyphs(both), [...glyphs(first), ...glyphs(second)]);
  assert.deepEqual(both.paths, [...first.paths, ...second.paths]);
  const start = first.paths[0]!.segments[0]!;
  assert.ok(start.kind === "move");
  assert.ok(start.x < 72); // The authored border extends across the corner.
  assert.equal(start.y, first.height - 72);
});

it("keeps Writer tables in document flow", async () => {
  const pdf = await convert([], "odt");
  assert.equal(pdf.glyphs.map(g => g.unicode).join(""), "A1B1A2B2A1B1A2B2");
  assert.equal(pdf.glyphs[0]!.matrix[4], 61.1);
  assert.equal(pdf.glyphs[8]!.matrix[4], 61.1);
  assert.ok(pdf.glyphs[8]!.baselineY < pdf.glyphs[6]!.baselineY);
});
