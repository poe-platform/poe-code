import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import recorded from "./fixtures/odt-cell-terminal-space.json" with {type: "json"};

function document(family: string, alignment: string, text: string, width = 144) {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="Table" style:family="table"><style:table-properties style:width="${width}pt" table:align="left"/></style:style>
      <style:style style:name="Column" style:family="table-column"><style:table-column-properties style:column-width="${width}pt"/></style:style>
      <style:style style:name="Row" style:family="table-row"><style:table-row-properties style:min-row-height="0.4in"/></style:style>
      <style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="3pt" fo:border="none"/></style:style>
      <style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:text-align="${alignment}"/><style:text-properties fo:font-family="${family}" fo:font-size="12.5pt" fo:font-weight="normal" fo:font-style="normal"/></style:style>
      <style:style style:name="Italic" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>
      <style:style style:name="Normal" style:family="text"><style:text-properties fo:font-style="normal"/></style:style>
      <style:style style:name="Empty" style:family="text"/>
      </office:automatic-styles><office:body><office:text><table:table table:style-name="Table"><table:table-column table:style-name="Column"/><table:table-row table:style-name="Row"><table:table-cell table:style-name="Cell">
      <text:p text:style-name="P">${text}</text:p>
      </table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, support
// 45363cd37d67fe0649e423ea047246bf2a7331fa. These are reference traces,
// not the partial diagnostic. Float PDF traces allow 0.0001pt; this does
// not claim raster identity or hide the recorded sub-0.00002pt residues.
for (const sample of recorded) it(`preserves the recorded terminal space and alignment: ${sample.id}`, async () => {
  const style = sample.mode === "empty-tail" ? "Empty" : sample.mode === "normal-tail" ? "Normal" : "Italic";
  const text = "AV jolt Test" + (sample.mode === "plain-tail" ? " " : `<text:span text:style-name="${style}"> </text:span>`);
  const page = await convert(document(sample.family, sample.alignment, text));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AV jolt Test ");
  assert.equal(page.paths.length, 0);
  assert.equal(page.images.length, 0);
  for (const [index, glyph] of page.glyphs.entries()) {
    const {character, x, y, font, size} = sample.glyphs[index]!;
    assert.equal(glyph.unicode, character);
    assert.equal(glyph.fontName, font);
    assert.equal(glyph.fontSize, size);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0001, `${index} x: ${glyph.matrix[4]} versus ${x}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.0001);
  }
});

for (const [name, input, expected] of [
  ["trimmed", "AB", "AB"],
  ["leading XML whitespace", " \n\t AB ", "AB "],
  ["collapsed terminal XML whitespace", "AB \n\t  ", "AB "],
  ["fragmented equivalent terminal whitespace", 'AB<text:span text:style-name="Empty"> </text:span><text:span text:style-name="Normal"> \n </text:span>', "AB "],
  ["counted leading and terminal blanks", '<text:s text:c="2"/>AB<text:s text:c="3"/>', "  AB   "],
  ["hard break", 'AB <text:line-break/>CD ', "AB CD "],
  ["style reset", '<text:span text:style-name="Italic">AB<text:span text:style-name="Normal"> </text:span></text:span>', "AB "]
] as const) it(`normalizes cell spaces without changing ${name}`, async () => {
  const page = await convert(document("Courier New", "left", input));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps terminal cell spaces atomic on ${failure}`, async () => {
  const input = document("Arial", "right", 'AV jolt Test<text:span text:style-name="Italic"> </text:span>');
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel terminal space");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const [name, text, width, origins] of [
  ["fitting", "AB ", 28.5, [57.15]],
  ["overflowing", "AB ", 28.4, [64.55]],
  ["wrapped", "AB CD ", 29, [65.15, 57.65]],
  ["hard break", "AB <text:line-break/>CD ", 144, [180.15, 172.65]],
  ["paragraph break", 'AB </text:p><text:p text:style-name="P">CD ', 144, [172.65, 172.65]],
  ["style reset", '<text:span text:style-name="Italic">AB<text:span text:style-name="Normal"> </text:span></text:span>', 144, [172.65]],
  ["same italic portion", '<text:span text:style-name="Italic">AB </text:span>', 144, [171.5]],
  ["counted", 'AB<text:s text:c="3"/>', 144, [157.65]]
] as const) it(`uses paragraph-terminal alignment width for ${name} blanks`, async () => {
  const page = await convert(document("Courier New", "right", text, width));
  const baselines = [...new Set(page.glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, origins.length);
  for (const [i, y] of baselines.entries()) {
    const glyph = page.glyphs.find(g => g.baselineY === y)!;
    assert.ok(Math.abs(glyph.matrix[4] - origins[i]!) < 0.0001, `${glyph.matrix[4]} versus ${origins[i]}`);
  }
});
