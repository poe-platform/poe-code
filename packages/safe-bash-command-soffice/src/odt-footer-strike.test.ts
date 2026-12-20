import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const strike = 'style:text-line-through-style="solid" style:text-line-through-type="single"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
// Keep the body control plain even when a test sets the document-wide paragraph default.
const document = (footer: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p text:style-name="Body">BODY marker</text:p></office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${style("Body", "paragraph", 'style:text-line-through-style="none"')}${styles}</office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy(); await backing.destroy();}
}

{
  it(`matches the supplied single-strike footer geometry without changing its text (command)`, async () => {
    const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-strike/odt-footer-${name}.odt`, import.meta.url))), "command");
    const plain = await load("arial12"), marked = await load("strike");
    assert.deepEqual(marked.glyphs, plain.glyphs);
    const footer = marked.glyphs.filter(g => g.baselineY < 100);
    assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
    assert.ok(footer.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
    assert.equal(plain.paths.length, 0);
    assert.equal(marked.paths.length, 1);
    const path = marked.paths[0]!, [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    // Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten.
    assert.ok(Math.abs(start.x - 54.1) < 0.001);
    assert.ok(Math.abs(end.x - 144.7) < 0.001);
    assert.ok(Math.abs(start.y - footer[0]!.baselineY - 3.1) < 0.06);
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
    assert.equal(start.x, footer[0]!.matrix[4]);
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, 54.1, footer[0]!.baselineY]);
  });

  for (const reset of ['style:text-line-through-style="none"', 'style:text-line-through-type="none"']) {
    it(`inherits strike, restores nested spans and honors ${reset} (command)`, async () => {
      const footer = '<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffP">I</text:p>';
      const styles = (decoration: string) => '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" ' + decoration + '/></style:default-style>' +
        style("Parent", "paragraph", `fo:font-weight="bold" fo:font-style="italic" fo:color="#ff0000" ${decoration}`) + style("Child", "paragraph", "", "Parent") +
        style("Parent", "text", 'style:text-line-through-style="none"') + style("Off", "text", reset) + style("OffP", "paragraph", reset) +
        style("On", "text", decoration) + style("OnChild", "text", "", "On");
      const marked = await convert(document(footer, styles(strike)), "command");
      const plain = await convert(document(footer, styles("")), "command");
      const appearance = (page: typeof marked) => page.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(value => Math.round(value * 1000) / 1000)}));
      assert.deepEqual(appearance(marked), appearance(plain), "strike leaves font, color and layout unchanged");
      const glyphs = marked.glyphs.filter(g => g.baselineY < 100);
      assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHI");
      // The resolved empty span splits F and G into separate authored portions.
      assert.equal(marked.paths.length, 5);
      const explicit = footer.replace('<text:span text:style-name="Off"/>', '<text:span text:style-name="Off"></text:span>');
      assert.deepEqual(await convert(document(explicit, styles(strike)), "command"), marked);
      for (const glyph of marked.glyphs) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = marked.paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
        });
        assert.equal(strokes.length, Number(glyph.baselineY < 100 && "ACDFGH".includes(glyph.unicode)), glyph.unicode);
        for (const path of strokes) assert.deepEqual(path.strokeColor, glyph.color);
      }
    });
  }

  it(`keeps footer underline and strikethrough independent (command)`, async () => {
    const input = document('<text:p>A<text:span text:style-name="Strike">B</text:span><text:span text:style-name="Underline">C</text:span><text:span text:style-name="Both">D</text:span>E</text:p>',
      style("Strike", "text", strike) + style("Underline", "text", 'style:text-underline-style="solid"') + style("Both", "text", 'style:text-underline-style="solid"', "Strike"));
    const {glyphs, paths} = await convert(input, "command");
    const footer = glyphs.filter(g => g.baselineY < 100);
    assert.equal(footer.map(g => g.unicode).join(""), "ABCDE");
    assert.equal(paths.length, 4);
    for (const glyph of footer) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const offsets = paths.flatMap(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle ? [start.y - glyph.baselineY] : [];
      });
      assert.equal(offsets.filter(y => y > 0).length, Number("BD".includes(glyph.unicode)), glyph.unicode);
      assert.equal(offsets.filter(y => y < 0).length, Number("CD".includes(glyph.unicode)), glyph.unicode);
    }
  });
}

// Source-derived physical hmtx widths on the 720dpi device; these are not
// additional oracle observations. At 9pt the rounded PDF advances differ.
for (const [font, size, wholeWidth, markerWidth] of [
  ["Arial", 9, 68, 28], ["Arial", 17, 128.4, 52.8],
  ["Times New Roman", 12, 83.6, 33.9], ["Courier New", 12, 93.6, 43.2]
] as const) for (const split of [false, true]) it(`uses physical footer strike bounds: ${font} ${size}pt ${split ? "span" : "whole"}`, async () => {
  const text = split ? 'FOOTER <text:span text:style-name="On">marker</text:span>' : "FOOTER marker";
  const input = (decoration: string) => document(`<text:p text:style-name="Footer">${text}</text:p>`,
    style("Footer", "paragraph", `fo:font-family="${font}" fo:font-size="${size}pt" ${split ? "" : decoration}`)
      + style("On", "text", split ? decoration : ""));
  const plain = await convert(input(""), "command"), marked = await convert(input(strike), "command");
  assert.deepEqual(marked.glyphs, plain.glyphs);
  assert.equal(marked.paths.length, 1);
  const footer = marked.glyphs.filter(glyph => glyph.baselineY < 100);
  const [start, end] = marked.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - footer[split ? 7 : 0]!.matrix[4]) < 0.001);
  assert.ok(Math.abs(end.x - start.x - (split ? markerWidth : wholeWidth)) < 0.001);
  const underline = 'style:text-underline-style="solid"';
  const underlined = await convert(input(underline), "command"), both = await convert(input(underline + " " + strike), "command");
  assert.deepEqual(both.glyphs, underlined.glyphs);
  assert.deepEqual(both.paths, [...underlined.paths, ...marked.paths], "strike preserves the independent underline geometry");
});

it("preserves wrapped footer glyphs and each line's strike coverage", async () => {
  const input = (decoration: string) => document(`<text:p text:style-name="Footer">${"FOOTER marker ".repeat(12)}</text:p>`,
    style("Footer", "paragraph", `fo:font-family="Arial" fo:font-size="12pt" ${decoration}`));
  const plain = await convert(input(""), "command"), marked = await convert(input(strike), "command");
  assert.equal(marked.glyphs.length, plain.glyphs.length);
  for (const [index, glyph] of marked.glyphs.entries()) {
    const expected = plain.glyphs[index]!;
    assert.equal(glyph.unicode, expected.unicode);
    assert.equal(glyph.fontName, expected.fontName);
    assert.equal(glyph.fontSize, expected.fontSize);
    assert.deepEqual(glyph.color, expected.color);
    for (const [component, value] of glyph.matrix.entries()) assert.ok(Math.abs(value - expected.matrix[component]!) < 1e-9);
    assert.ok(Math.abs(glyph.advanceWidth - expected.advanceWidth) < 1e-9);
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = marked.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
        && Math.abs(start.y - glyph.baselineY - 3.1) < 0.001;
    });
    if (glyph.unicode !== " ") assert.equal(strokes.length, Number(glyph.baselineY < 100), glyph.unicode);
  }
  assert.ok(new Set(marked.glyphs.filter(glyph => glyph.baselineY < 100).map(glyph => glyph.baselineY)).size > 1);
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves struck footer source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Strike">Footer</text:p>', style("Strike", "paragraph", strike)), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel struck footer conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
