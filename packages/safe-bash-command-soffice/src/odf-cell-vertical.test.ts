import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

async function convert(format: "odt" | "odp", alignment: string, inherited = false, tall = false, defaults = false) {
  const property = format === "odt" ? "style:vertical-align" : "draw:textarea-vertical-align";
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:table="table" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg"';
  const cellProperties = `<style:table-cell-properties fo:padding-top="3pt" fo:padding-bottom="9pt" fo:background-color="#ffff00" ${alignment ? `${property}="${alignment}"` : ""}/>`;
  const style = defaults ? `<style:default-style style:family="table-cell">${cellProperties}</style:default-style>` : `<style:style style:name="Parent" style:family="table-cell">${cellProperties}</style:style>`;
  const table = `<table:table><table:table-column table:number-columns-repeated="2"/><table:table-row table:style-name="Row"><table:table-cell table:style-name="${inherited ? "Child" : defaults ? "" : "Parent"}"><text:p>A</text:p></table:table-cell><table:table-cell><text:p>${tall ? "B<text:line-break/>C<text:line-break/>D<text:line-break/>E<text:line-break/>F<text:line-break/>G" : "B"}</text:p></table:table-cell></table:table-row></table:table>`;
  const body = format === "odt" ? `<office:text>${table}<text:p>After</text:p></office:text>` : `<office:presentation><draw:page><draw:frame draw:style-name="Neutral" svg:x="1in" svg:y="1in" svg:width="6in" svg:height="1in">${table}</draw:frame></draw:page></office:presentation>`;
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${style}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style><style:style style:name="Child" style:family="table-cell" style:parent-style-name="Parent"/><style:style style:name="Row" style:family="table-row"><style:table-row-properties style:min-row-height="1in" style:row-height="1in"/></style:style></office:automatic-styles><office:body>${body}</office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${format}`, input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", `/input.${format}`]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

for (const format of ["odt", "odp"] as const) for (const tall of [false, true]) {
  it(`${format} aligns cell content within fixed geometry (${tall ? "tall neighbor" : "one inch row"})`, async () => {
    const top = await convert(format, "top", false, tall);
    const middle = await convert(format, "middle", true, tall);
    const bottom = await convert(format, "bottom", false, tall);
    assert.deepEqual(await convert(format, "", false, tall), top);
    for (const display of [middle, bottom]) {
      assert.deepEqual(display.paths, top.paths);
      assert.deepEqual(display.glyphs.slice(1), top.glyphs.slice(1));
      assert.equal(display.glyphs[0]!.matrix[4], top.glyphs[0]!.matrix[4]);
    }
    const shift = top.glyphs[0]!.baselineY - bottom.glyphs[0]!.baselineY;
    assert.ok(shift > 30, `Expected available cell space, got ${shift}`);
    assert.ok(Math.abs(top.glyphs[0]!.baselineY - middle.glyphs[0]!.baselineY - shift / 2) < 0.002);
    assert.deepEqual(await convert(format, "bottom", true, tall), bottom);
    const fill = bottom.paths.find(path => path.fillColor)!.segments[0]!;
    assert.ok(fill.kind === "rect");
    assert.ok(bottom.glyphs[0]!.baselineY >= fill.y + 9 - 0.01);
    assert.ok(bottom.glyphs[0]!.baselineY - fill.y < 24);
  });
  it(`${format} inherits default cell alignment (${tall})`, async () => {
    const top = await convert(format, "top", false, tall, true);
    const bottom = await convert(format, "bottom", false, tall, true);
    assert.deepEqual(bottom.paths, top.paths);
    assert.ok(top.glyphs[0]!.baselineY - bottom.glyphs[0]!.baselineY > 30);
  });
}
