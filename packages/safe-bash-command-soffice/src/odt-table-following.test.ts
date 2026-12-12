import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

// Recorded LibreOfficeDev 24.8.8.0.0 WASM baselines, measured from page top.
for (const [name, expected] of [
  ["odt-table-layout-plain", 122.85],
  ["odt-cell-baselines/odt-table-next-arial9", 120.05],
  ["odt-cell-baselines/odt-table-next-arial18", 128.5],
  ["odt-cell-baselines/odt-table-next-times12", 122.8],
  ["odt-cell-baselines/odt-table-next-courier12", 121.6],
  ["odt-table-next-one-row", 94.05],
  ["odt-table-next-three-rows", 151.65],
  ["odt-cell-baselines/odt-table-next-body-before", 136.65],
  ["odt-table-next-empty-after", 136.65],
  ["odt-border-model-separating", 122.85],
  ["odt-border-model-collapsing", 126.85],
] as const) {
  it(`resumes paragraph flow after ${name}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.slice(-5).map(glyph => glyph.unicode).join(""), name.endsWith("empty-after") ? "blank" : "After");
      const baseline = page.height - glyphs.at(-1)!.baselineY;
      assert.ok(Math.abs(baseline - expected) < 0.1, `${baseline} != ${expected}`);
    } finally { await fs.destroy(); }
  });
}

for (const [name, tableSpace, paragraphSpace, pageHeight, pages, baseline] of [
  ["table bottom", 12, 0, 792, 1, 134.85],
  ["paragraph top", 0, 18, 792, 1, 140.85],
  ["added authored spacing", 12, 18, 792, 1, 152.85],
  ["reversed authored spacing", 18, 12, 792, 1, 152.85],
  ["equal authored spacing", 6, 6, 792, 1, 134.85],
  ["fits near page bottom", 0, 0, 185, 1, 122.85],
  ["authored spacing overflows", 18, 0, 185, 2, 65.25]
] as const) it(`preserves ${name} after an ODT table`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:table="table" xmlns:text="text" xmlns:fo="fo"';
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${pageHeight}pt" fo:margin-top="54pt" fo:margin-bottom="54pt" fo:margin-left="54pt" fo:margin-right="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="Parent" style:family="table"><style:table-properties fo:margin-bottom="${tableSpace}pt"/></style:style>
      <style:style style:name="Table" style:family="table" style:parent-style-name="Parent"/>
      <style:style style:name="Row" style:family="table-row"><style:table-row-properties style:min-row-height="28.8pt"/></style:style>
      <style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="0pt" fo:border="none"/></style:style>
      <style:style style:name="Text" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style>
      <style:style style:name="After" style:family="paragraph" style:parent-style-name="Text"><style:paragraph-properties fo:margin-top="${paragraphSpace}pt"/></style:style>
      </office:automatic-styles><office:body><office:text><table:table table:style-name="Table">${[1, 2].map(() => '<table:table-row table:style-name="Row"><table:table-cell table:style-name="Cell"><text:p text:style-name="Text">Cell</text:p></table:table-cell></table:table-row>').join("")}</table:table><text:p text:style-name="After">After</text:p></office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, pages);
    const page = pdf.getPage(pages - 1), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.slice(-5).map(glyph => glyph.unicode).join(""), "After");
    const actual = page.height - glyphs.at(-1)!.baselineY;
    assert.ok(Math.abs(actual - baseline) < 0.1, `${actual} != ${baseline}`);
  } finally { await fs.destroy(); }
});
