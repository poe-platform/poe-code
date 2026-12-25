import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import samples from "./fixtures/odt-table-origin/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    return await readFuseFile(fs, "/output/input.pdf");
  } finally {await fs.destroy();}
}
function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} versus ${expected}`);
}

// Origins: recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev
// 24.8.8.0.0 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Font outlines and advances are recorded from the same actual WASM PDFs;
// Body PDF hashes preserve revision 36140c954b91b576d51071d4c86478a13a804c61,
// independently rechecked against native text, fonts, advances and origins.
for (const sample of samples) it(`matches recorded table glyphs and origins without changing body PDFs: ${sample.id}`, async () => {
  const fixture = (mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-table-origin/${sample.id}-${mode}.odt`, import.meta.url)));
  const pdf = PdfDocument.load(await convert(fixture("table")));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "BeforeAV jolt TestAfter");
  assert.equal(page.paths.length, 0);
  const lines = [page.glyphs.slice(0, 6), page.glyphs.slice(6, 18), page.glyphs.slice(18)];
  for (const [lineIndex, glyphs] of lines.entries()) {
    const [x, y] = sample.origins[lineIndex]!;
    close(glyphs[0]!.matrix[4], x!);
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName, sample.fonts[lineIndex]);
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
      close(glyph.matrix[5], y!);
      close(glyph.matrix[4] - glyphs[0]!.matrix[4], sample.advances[lineIndex]![index]!);
    }
    const outlines = glyphs.filter(g => g.unicode !== " ").map(g => g.outline?.segments.map(segment =>
      Object.fromEntries(Object.entries(segment).map(([key, value]) => [key, typeof value === "number"
        ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(6)) : value]))));
    assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256[lineIndex]);
  }
  assert.equal(createHash("sha256").update(await convert(fixture("body"))).digest("hex"), sample.bodySha256);
});

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function tableOnly(paragraphMode = "", pageMode = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Table" style:family="table"><style:table-properties style:width="6in" table:align="left"/></style:style>
      <style:style style:name="Column" style:family="table-column"><style:table-column-properties style:column-width="2in"/></style:style>
      <style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="9pt" fo:border="2pt solid #ff0000" fo:background-color="#ffff00"/></style:style>
      ${["start", "center", "end"].map(alignment => `<style:style style:name="${alignment}" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:text-align="${alignment}"/></style:style>`).join("")}
      </office:automatic-styles><office:body><office:text><table:table table:style-name="Table">
      ${'<table:table-column table:style-name="Column"/>'.repeat(3)}
      ${`<table:table-row>${["start", "center", "end"].map(alignment => `<table:table-cell table:style-name="Cell"><text:p text:style-name="${alignment}">AV</text:p></table:table-cell>`).join("")}</table:table-row>`.repeat(2)}
      </table:table></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>
      <style:style style:name="Base" style:family="paragraph"><style:paragraph-properties ${paragraphMode ? `style:writing-mode="${paragraphMode}"` : ""}/><style:text-properties fo:font-family="Courier New" fo:font-size="12pt"/></style:style>
      </office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in" ${pageMode ? `style:writing-mode="${pageMode}"` : ""}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}

it("applies the glyph offset in table-only documents without moving padded aligned cells, fills, borders or baselines", async () => {
  const ordinary = await convert(tableOnly());
  assert.deepEqual(await convert(tableOnly("lr-tb", "lr-tb")), ordinary);
  const page = PdfDocument.load(ordinary).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AV".repeat(6));
  const fills = page.paths.filter(path => path.fillColor).flatMap(path => path.segments);
  assert.equal(fills.length, 6);
  assert.equal(page.paths.filter(path => path.strokeColor).length, 24);
  for (const [index, fill] of fills.entries()) {
    assert.ok(fill.kind === "rect");
    close(fill.x, 54 + index % 3 * 144);
    close(fill.width, 144);
    const glyph = page.glyphs[index * 2]!;
    // Border + padding stay on the layout origin; right alignment includes
    // the endpoint twip, and glyph paint adds its separate 0.1pt origin.
    close(glyph.matrix[4] - fill.x, [11.1, 64.9, 118.75][index % 3]!);
    close(page.glyphs[index * 2 + 1]!.matrix[4] - glyph.matrix[4], 7.2);
  }
  for (const [paragraphMode, pageMode] of [["rl-tb", ""], ["tb-rl", ""], ["", "rl-tb"], ["", "tb-rl"]]) {
    const excluded = PdfDocument.load(await convert(tableOnly(paragraphMode, pageMode))).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.paths, excluded.paths);
    for (const [index, glyph] of page.glyphs.entries()) {
      const control = excluded.glyphs[index]!;
      assert.equal(glyph.fontName, control.fontName);
      assert.equal(glyph.fontSize, control.fontSize);
      assert.equal(glyph.baselineY, control.baselineY);
      assert.deepEqual(glyph.matrix.slice(0, 4), control.matrix.slice(0, 4));
      // Unsupported writing modes keep both their old alignment and origin.
      close(glyph.matrix[4] - control.matrix[4], index % 6 >= 4 ? 0.15 : 0.1);
    }
  }
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves table source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = tableOnly();
  const previous = encode("previous PDF"), reason = new Error("cancel table export");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = async (...args) => {controller.abort(reason); return publish(...args);};
    }
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
