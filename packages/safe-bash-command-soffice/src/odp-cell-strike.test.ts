import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:presentation><draw:page><draw:frame draw:style-name="Neutral" svg:x="72pt" svg:y="72pt" svg:width="90pt" svg:height="200pt"><table:table><table:table-row><table:table-cell table:style-name="Cell">${body}</table:table-cell></table:table-row></table:table></draw:frame></draw:page></office:presentation></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style>${styles}<style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:border="none"/></style:style></office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    return {height: pdf.getPage(0).height, body: glyphs, paths: pdf.getPage(0).evaluateDisplayList().paths};
  } finally { await fs.destroy(); }
}

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odp-cell-format-${name}`, import.meta.url)));
function near(actual: number, expected: number, tolerance = 0.05) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
{
  it(`retains cell single strikes against the recorded WASM geometry (command)`, async () => {
    const plain = await convert(await fixture("plain.odp"), "command"), marked = await convert(await fixture("strike.odp"), "command");
    // Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
    assert.equal(marked.body.map(g => g.unicode).join(""), plain.body.map(g => g.unicode).join(""));
    marked.body.forEach((glyph, i) => {
      near(glyph.matrix[4], plain.body[i]!.matrix[4], 0.000001);
      near(glyph.baselineY, plain.body[i]!.baselineY, 0.000001);
    });
    assert.equal(plain.paths.length, 0);
    assert.equal(marked.paths.filter(p => p.segments[0]?.kind === "move" && p.segments[0].x < 360).length, 4);
    for (const label of ["A1", "B1", "A2", "B2"]) {
      const index = marked.body.map(g => g.unicode).join("").indexOf(label);
      const glyphs = marked.body.slice(index, index + 2);
      const path = marked.paths.find(p => p.segments[0]?.kind === "move" && Math.abs(p.segments[0].x - glyphs[0]!.matrix[4]) < 0.01 && Math.abs(p.segments[0].y - glyphs[0]!.baselineY - 4.706) < 0.05);
      assert.ok(path, `missing cell strike for ${label}`);
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      near(start.y - glyphs[0]!.baselineY, 4.706);
      near(path.strokeWidth, 0.992, 0.02);
      near(end.x, glyphs[1]!.matrix[4] + glyphs[1]!.advanceWidth, 0.001);
      near(end.x - start.x, 21.997, 0.15);
      assert.equal(start.y, end.y);
    }
    const bodyPaths = marked.paths.filter(p => p.segments[0]?.kind === "move" && p.segments[0].x >= 360);
    assert.ok(bodyPaths.length > 0, "body strike remains");
    const bodyGlyph = marked.body.find(g => g.matrix[4] >= 360)!;
    for (const path of bodyPaths) {
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      // Native body and cells share 4.706pt / 0.992pt metrics; our PDF uses whole twips.
      near(start.y - bodyGlyph.baselineY, 4.706, 0.01);
      near(path.strokeWidth, 0.992, 0.01);
    }
  });
  for (const reset of ['style:text-line-through-style="none"', 'style:text-line-through-type="none"']) {
    it(`inherits, resets and wraps mixed cell strikes: ${reset} (command)`, async () => {
      const body = '<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="On">C</text:span>D</text:span>E</text:p><text:p>F<text:span text:style-name="On">GGGG GGGG GGGG</text:span>H</text:p><text:p text:style-name="OffP">I</text:p>';
      const styles = (decoration: string) =>
        style("Parent", "paragraph", `fo:font-size="18pt" fo:font-family="Arial" ${decoration}`) + style("Child", "paragraph", "", "Parent") +
        style("On", "text", `fo:font-size="18pt" fo:color="#ff0000" ${decoration}`) + style("Off", "text", reset) + style("OffP", "paragraph", reset, "Parent");
      const {body: glyphs, paths} = await convert(document(body, styles('style:text-line-through-style="solid" style:text-line-through-type="single"')), "command");
      const plain = await convert(document(body, styles("")), "command");
      assert.equal(glyphs.length, plain.body.length);
      glyphs.forEach((glyph, i) => {
        const control = plain.body[i]!;
        assert.equal(glyph.unicode, control.unicode);
        assert.equal(glyph.fontName, control.fontName);
        assert.equal(glyph.fontSize, control.fontSize);
        assert.deepEqual(glyph.color, control.color);
        glyph.matrix.forEach((value, axis) => near(value, control.matrix[axis]!, 0.000001));
        near(glyph.advanceWidth, control.advanceWidth, 0.000001);
      });
      assert.equal(plain.paths.length, 0);
      assert.ok(new Set(glyphs.filter(g => g.unicode === "G").map(g => g.baselineY)).size > 1, "decorated run wraps");
      for (const glyph of glyphs.filter(g => g.unicode !== " ")) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
        });
        assert.equal(strokes.length, Number("ACEG".includes(glyph.unicode)), glyph.unicode);
        for (const path of strokes) assert.deepEqual(path.strokeColor, glyph.color);
      }
    });
  }
  for (const size of [12, 24]) it(`scales cell strike with font size ${size}pt (command)`, async () => {
    const {body, paths} = await convert(document('<text:p text:style-name="Strike">ABC</text:p>',
      style("Strike", "paragraph", `fo:font-size="${size}pt" fo:font-family="Arial" style:text-line-through-style="solid"`)), "command");
    assert.equal(paths.length, 1);
    const path = paths[0]!, start = path.segments[0]!;
    assert.ok(start.kind === "move");
    near(start.y - body[0]!.baselineY, 4.706 * size / 18, 0.1);
    near(path.strokeWidth, 0.992 * size / 18, 0.1);
  });

  it(`keeps cell underline and strike independent (command)`, async () => {
    const {body, paths} = await convert(document('<text:p>A<text:span text:style-name="Strike">B</text:span><text:span text:style-name="Underline">C</text:span><text:span text:style-name="Both">D</text:span>E</text:p>',
      style("Strike", "text", 'style:text-line-through-style="solid"') + style("Underline", "text", 'style:text-underline-style="solid"') + style("Both", "text", 'style:text-underline-style="solid"', "Strike")), "command");
    assert.equal(paths.length, 4);
    for (const glyph of body) {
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

for (const failure of ["budget", "cancel"] as const) it(`preserves source and existing PDF on cell strike ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = await fixture("strike.odp"), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel struck cell"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.odp", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", "pdf", "/input.odp"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally { await backing.destroy(); }
});
