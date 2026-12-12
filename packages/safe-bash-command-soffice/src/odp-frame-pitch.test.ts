import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.getPageCount(), 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Actual LibreOffice WASM 24.8.8.0.0, converter 2.7.2; all ten baselines,
// measured from the top of the page. No native reference tools run in tests.
const cases = JSON.parse(await readFile(new URL("./fixtures/odp-frame-pitch/baselines.json", import.meta.url), "utf8")) as {id: string; fontSize: number; baselines: number[]}[];
for (const {id, fontSize, baselines} of cases) it(`matches Impress device pitch: ${id}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-frame-pitch/${id}.odp`, import.meta.url)));
  const glyphs = await convert(input, "command");
  assert.equal(glyphs.map(g => g.unicode).join(""), Array.from({length: 10}, (_, i) => `Line${i}`).join(""));
  const lines = glyphs.filter(g => g.unicode === "L");
  assert.equal(lines.length, 10);
  for (const [i, line] of lines.entries()) {
    assert.ok(Math.abs(540 - line.matrix[5] - baselines[i]!) <= 72 / 2540 + 0.002,
      `line ${i}: ${540 - line.matrix[5]} versus ${baselines[i]}`);
    assert.ok(Math.abs(lines[0]!.matrix[5] - line.matrix[5] - (baselines[i]! - baselines[0]!)) <= 72 / 2540 + 0.002,
      `accumulated pitch at line ${i}`);
    assert.ok(Math.abs(line.matrix[4] - 79.087) < 0.002);
    assert.equal(line.fontSize, fontSize);
  }
});

for (const boundary of ["paragraph", "break"]) it(`combines mixed font and size maxima across a ${boundary}`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const next = boundary === "paragraph" ? '</text:p><text:p text:style-name="P">' : '<text:line-break/>';
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles>
    <style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-size="18pt" fo:font-family="Times New Roman"/></style:style>
    <style:style style:name="A" style:family="text"><style:text-properties fo:font-size="36pt" fo:font-family="Arial"/></style:style>
    <style:style style:name="C" style:family="text"><style:text-properties fo:font-size="36pt" fo:font-family="Courier New"/></style:style>
    <style:style style:name="S" style:family="text"><style:text-properties fo:font-size="8pt" fo:font-family="Arial"/></style:style>
    </office:automatic-styles><office:body><office:presentation><draw:page><draw:frame svg:x="72pt" svg:y="36pt" svg:width="400pt" svg:height="400pt"><draw:text-box><text:p text:style-name="P"><text:span text:style-name="A">A</text:span> <text:span text:style-name="C">C</text:span> <text:span text:style-name="S">s</text:span>${next}T</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
  const glyphs = await convert(input, "file");
  const letters = glyphs.filter(g => g.unicode.trim());
  assert.equal(letters.map(g => g.unicode).join(""), "ACsT");
  assert.deepEqual(letters.map(g => g.fontSize), [36, 36, 8, 18]);
  // Arial supplies the tallest ascent (272 device pixels), Courier the deepest
  // descent (90). Their combined 362 pixels occupy 1532 hundredths-mm.
  for (const glyph of letters.slice(0, 3)) assert.ok(Math.abs(792 - glyph.matrix[5] - 72.17) < 0.03);
  assert.ok(Math.abs(792 - letters[3]!.matrix[5] - (55.616 + 1532 * 72 / 2540)) < 0.03);
});

for (const boundary of ["paragraph", "break"]) {
  it(`preserves fractional mixed-font pitch across ${boundary}s with natural spacing`, async () => {
    const next = boundary === "paragraph" ? '</text:p><text:p text:style-name="P">' : '<text:line-break/>';
    const line = '<text:span text:style-name="A">A</text:span> <text:span text:style-name="C">C</text:span>';
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg"><office:automatic-styles>
      <style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-size="8pt"/></style:style>
      <style:style style:name="A" style:family="text"><style:text-properties fo:font-size="14.5pt" fo:font-family="Arial"/></style:style>
      <style:style style:name="C" style:family="text"><style:text-properties fo:font-size="11.5pt" fo:font-family="Courier New"/></style:style>
      </office:automatic-styles><office:body><office:presentation><draw:page><draw:frame svg:x="72pt" svg:y="36pt" svg:width="400pt" svg:height="400pt"><draw:text-box><text:p text:style-name="P">${Array(10).fill(line).join(next)}</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
    const letters = (await convert(input, "file")).filter(g => g.unicode.trim());
    assert.equal(letters.map(g => g.unicode).join(""), "AC".repeat(10));
    // Arial's 110-pixel ascent maps to 466 hundredths-mm; Courier's
    // 29-pixel descent maps to 123. The mixed line therefore occupies 589.
    const pitch = 589 * 72 / 2540;
    for (let i = 0; i < 10; i++) {
      const a = letters[2 * i]!, c = letters[2 * i + 1]!;
      assert.deepEqual([a.fontSize, c.fontSize], [14.5, 11.5]);
      assert.equal(a.matrix[5], c.matrix[5]);
      assert.ok(Math.abs(letters[0]!.matrix[5] - a.matrix[5] - i * pitch) < 0.002, `line ${i}`);
    }
  });
}
