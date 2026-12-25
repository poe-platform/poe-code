import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const decoration = 'style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto"';
const style = (name: string, family: string, mode = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${mode ? `${decoration} style:text-overline-mode="${mode}"` : ""}/></style:style>`;
async function convert(body: string, styles: string, automatic = "") {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.getPageCount(), 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

function covered(page: Awaited<ReturnType<typeof convert>>, glyph: Awaited<ReturnType<typeof convert>>["glyphs"][number]) {
  const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
  return page.paths.some(path => {
    const [start, end] = path.segments;
    return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
      && start.y > glyph.baselineY + 10 && start.y < glyph.baselineY + 20;
  });
}

// Recorded LibreOffice WASM 2.7.2: the enabled paragraph, inherited and span
// cases leave the space uncovered; plain, continuous reset and off cover it.
for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`skips only whitespace in Writer word overlines (${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" ${decoration}/></style:default-style>`;
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const styles = defaults + style("Base", "paragraph", "skip-white-space");
  const automatic = style("Direct", "paragraph", "skip-white-space") + style("Child", "paragraph", "", "Base") + style("Span", "text", "skip-white-space") + style("Reset", "text", "continuous") + style("Off", "paragraph", "continuous", "Base");
  const actual = await convert(body, styles, automatic);
  const plain = await convert(body, styles.replaceAll("skip-white-space", "continuous"), automatic.replaceAll("skip-white-space", "continuous"));
  assert.deepEqual(actual.glyphs, plain.glyphs, "word mode must not change text or layout");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(6));
  const baselines = [...new Set(actual.glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, 6);
  for (const glyph of actual.glyphs) {
    const row = baselines.indexOf(glyph.baselineY);
    assert.equal(covered(plain, glyph), true, `continuous row ${row}: ${glyph.unicode}`);
    assert.equal(covered(actual, glyph), glyph.unicode !== " " || row === 0 || row >= 4, `word mode row ${row}: ${glyph.unicode}`);
  }
  for (const path of actual.paths) assert.ok(plain.paths.some(control => control.strokeWidth === path.strokeWidth
    && JSON.stringify(control.strokeColor) === JSON.stringify(path.strokeColor)
    && control.segments.length === path.segments.length && control.segments.every((segment, index) => {
      const other = path.segments[index]!;
      return segment.kind === "move" && other.kind === "move" || segment.kind === "line" && other.kind === "line"
        ? Math.abs(segment.x - other.x) < 0.000001 && segment.y === other.y : false;
    })), "keeps single-solid geometry and color");
});

it("inherits default word overlines and restores nested span modes around counted spaces", async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${decoration} style:text-overline-mode="skip-white-space" style:text-underline-style="solid" style:text-line-through-style="solid"/></style:default-style>`;
  const styles = defaults + style("Reset", "text", "continuous") + style("Words", "text", "skip-white-space") + style("Child", "text", "", "Words");
  const body = '<text:p>A<text:s text:c="2"/>A<text:span text:style-name="Reset">B B<text:span text:style-name="Child">C<text:s text:c="2"/>C<text:span>D D</text:span>C C</text:span>B B</text:span>A A</text:p>';
  const actual = await convert(body, styles);
  const plain = await convert(body, styles.replaceAll("skip-white-space", "continuous"));
  // Different decoration batches change only floating-point accumulation.
  const numbers: number[][] = [[], []];
  const structures = [actual.glyphs, plain.glyphs].map((glyphs, index) => JSON.stringify(glyphs, (_key, value: unknown) => {
    if (typeof value !== "number") return value;
    numbers[index]!.push(value);
    return 0;
  }));
  assert.equal(structures[0], structures[1]);
  assert.equal(numbers[0]!.length, numbers[1]!.length);
  numbers[0]!.forEach((value, index) => assert.ok(Math.abs(value - numbers[1]![index]!) < 1e-9));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "A  AB BC  CD DC CB BA A");
  let letter = "";
  for (const glyph of actual.glyphs) {
    if (glyph.unicode !== " ") letter = glyph.unicode;
    assert.equal(covered(actual, glyph), glyph.unicode !== " " || letter === "B", `${letter}: ${glyph.unicode}`);
  }
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lowerDecorations = (page: typeof actual) => page.paths.flatMap(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY + 10
        ? [{y: start.y, width: path.strokeWidth, color: path.strokeColor}] : [];
    }).sort((left, right) => left.y - right.y);
    assert.deepEqual(lowerDecorations(actual), lowerDecorations(plain), "underline and strike retain continuous coverage");
  }
});

it("keeps word overlines on shaped text and alongside word underlines", async () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" ${decoration} style:text-overline-mode="skip-white-space" style:text-underline-style="solid" style:text-underline-mode="skip-white-space"/></style:default-style>`;
  for (const text of ["Abc Def", "ÁB ĆD", "Abc&#160;Def"]) {
    const body = `<text:p>${text}</text:p>`;
    const actual = await convert(body, styles);
    const plain = await convert(body, styles.replace('style:text-overline-mode="skip-white-space"', 'style:text-overline-mode="continuous"'));
    assert.deepEqual(actual.glyphs, plain.glyphs);
    for (const glyph of actual.glyphs.filter(g => g.advanceWidth > 0)) {
      assert.equal(covered(actual, glyph), !!glyph.unicode.trim(), JSON.stringify(glyph.unicode));
      assert.equal(covered(plain, glyph), true);
    }
  }
});
