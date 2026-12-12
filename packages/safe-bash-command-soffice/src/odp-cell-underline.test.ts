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
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:presentation><draw:page><draw:frame svg:x="72pt" svg:y="72pt" svg:width="90pt" svg:height="200pt"><table:table><table:table-row><table:table-cell table:style-name="Cell">${body}</table:table-cell></table:table-row></table:table></draw:frame></draw:page></office:presentation></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}<style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:border="none"/></style:style></office:styles></office:document-styles>`)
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

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odp-cell-underline/${name}`, import.meta.url)));
function near(actual: number, expected: number, tolerance = 0.05) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
for (const route of ["command", "file"] as const) {
  // Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
  // uses each span's text RGB for its default underline or strikethrough.
  for (const name of [
    "decor-color-underline-black", "decor-color-underline-red", "decor-color-underline-blue",
    "decor-color-strike-black", "decor-color-strike-red", "decor-color-strike-blue",
    "style-next-underline-reset", "style-next-underline-wrap"
  ]) it(`uses text color for cell decorations: ${name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-cell-underline-color/odp-cell-${name}.odp`, import.meta.url)));
    const {body, paths} = await convert(input, route);
    const mixed = name.startsWith("style-next"), wrapped = name.endsWith("wrap"), strike = name.includes("strike");
    const color = name.endsWith("black") ? [0, 0, 0] : name.endsWith("blue") ? [0, 0, 1] : [1, 0, 0];
    const cellRuns = mixed ? [
      ["Before ", color], ["Plain", [0, 0, 1]], [wrapped ? " After Alpha Beta Gamma Delta Epsilon" : " After", color]
    ] as const : [["A1B1A2B2", color]] as const;
    const runs = [...(mixed ? Array.from({length: 4}, () => cellRuns).flat() : cellRuns), ["BODY CONTROL", color] as const];
    assert.deepEqual(body.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b]]),
      runs.flatMap(([text, rgb]) => Array.from(text, character => [character, rgb])));
    assert.ok(body.every(g => g.fontSize === (wrapped ? 12 : 18)), "font sizes remain unchanged");
    const cells = body.filter(g => g.matrix[4] < 360);
    if (wrapped) assert.ok(new Set(cells.map(g => g.baselineY)).size > 2, "cell text wraps across lines");
    assert.ok(paths.some(p => p.segments[0]?.kind === "move" && p.segments[0].x >= 360), "body decoration remains");
    for (const glyph of body.filter(g => g.unicode !== " ")) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle &&
          (strike ? start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2 :
            start.y < glyph.baselineY && start.y > glyph.baselineY - 3);
      });
      const decorated = !(mixed && glyph.color.b === 1);
      assert.equal(strokes.length, Number(decorated), `${glyph.unicode} at ${glyph.matrix[4]}, ${glyph.baselineY}`);
      for (const path of strokes) assert.deepEqual(path.strokeColor, glyph.color);
    }
  });
  for (const location of ["frame", "table"]) for (const color of ["008000", "0000ff", "font-color"]) {
    it(`matches recorded WASM explicit underline paint: ${location}/${color} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-explicit-underline-color/format-reduced-underline-${location}-${color}.odp`, import.meta.url)));
      const {body, paths} = await convert(input, route);
      // LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2:
      // red 18pt glyphs, independently green/blue or automatic red underline.
      assert.equal(body.map(g => g.unicode).join(""), location === "frame" ? "BODY CONTROL" : "A1B1A2B2");
      for (const glyph of body) {
        assert.equal(glyph.fontSize, 18);
        assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [1, 0, 0]);
        if (glyph.unicode === " ") continue;
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
        });
        assert.equal(strokes.length, 1);
        const paint = strokes[0]!.strokeColor!;
        const expected = color === "008000" ? [0, 128 / 255, 0] : color === "0000ff" ? [0, 0, 1] : [1, 0, 0];
        [paint.r, paint.g, paint.b].forEach((channel, i) => near(channel, expected[i]!, 0.001));
      }
    });
  }
  for (const color of ["#008000", "#0000ff", "font-color", ""] as const) {
    it(`resolves explicit underline color and nested font-color resets: ${color} (${route})`, async () => {
      const input = document('<text:p text:style-name="Child">A<text:span text:style-name="Blue">B<text:span text:style-name="Reset">C</text:span>D</text:span>E GGGG GGGG GGGG</text:p>',
        style("Parent", "paragraph", `fo:font-size="18pt" fo:color="#ff0000" style:text-underline-style="solid" ${color ? `style:text-underline-color="${color}"` : ""}`) +
        style("Child", "paragraph", "", "Parent") + style("Blue", "text", 'fo:color="#0000ff"') +
        style("Reset", "text", 'style:text-underline-color="font-color"'));
      const {body, paths} = await convert(input, route);
      assert.equal(body.map(g => g.unicode).join(""), "ABCDE GGGG GGGG GGGG");
      assert.ok(new Set(body.map(g => g.baselineY)).size > 1, "text wraps");
      for (const glyph of body.filter(g => g.unicode !== " ")) {
        const blue = "BCD".includes(glyph.unicode);
        assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], blue ? [0, 0, 1] : [1, 0, 0]);
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
        });
        assert.equal(strokes.length, 1, glyph.unicode);
        const paint = strokes[0]!.strokeColor!;
        const expected = glyph.unicode === "C" || !color.startsWith("#") ? [glyph.color.r, glyph.color.g, glyph.color.b]
          : color === "#008000" ? [0, 128 / 255, 0] : [0, 0, 1];
        [paint.r, paint.g, paint.b].forEach((channel, i) => near(channel, expected[i]!, 0.001));
      }
    });
  }
  it(`retains cell single underlines against the recorded WASM geometry (${route})`, async () => {
    const plain = await convert(await fixture("plain.odp"), route), marked = await convert(await fixture("underline.odp"), route);
    // Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
    const reference = PdfDocument.load(await fixture("underline-wasm.pdf")).getPage(0).evaluateDisplayList();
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
      const expectedGlyph = reference.glyphs.find(g => g.unicode === label[0])!;
      const expected = reference.paths.find(p => p.segments[0]?.kind === "move" && Math.abs(p.segments[0].x - expectedGlyph.matrix[4]) < 0.1)!;
      assert.ok(expected);
      const path = marked.paths.find(p => p.segments[0]?.kind === "move" && Math.abs(p.segments[0].x - glyphs[0]!.matrix[4]) < 0.01 && Math.abs(p.segments[0].y - glyphs[0]!.baselineY) < 3);
      assert.ok(path, `missing cell underline for ${label}`);
      const [start, end] = path.segments, expectedStart = expected.segments[0]!;
      assert.ok(start?.kind === "move" && end?.kind === "line" && expectedStart.kind === "move");
      near(glyphs[0]!.baselineY - start.y, expectedGlyph.baselineY - expectedStart.y);
      near(path.strokeWidth, expected.strokeWidth, 0.02);
      near(end.x, glyphs[1]!.matrix[4] + glyphs[1]!.advanceWidth, 0.001);
      near(end.x - start.x, expected.segments[1]!.kind === "line" ? expected.segments[1]!.x - expectedStart.x : NaN, 0.15);
      assert.equal(start.y, end.y);
    }
    assert.ok(marked.paths.some(p => p.segments[0]?.kind === "move" && p.segments[0].x >= 360), "body underline remains");
  });
  for (const reset of ['style:text-underline-style="none"', 'style:text-underline-type="none"']) {
    it(`inherits, resets and wraps mixed cell underlines: ${reset} (${route})`, async () => {
      const input = document('<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="On">C</text:span>D</text:span>E</text:p><text:p>F<text:span text:style-name="On">GGGG GGGG GGGG</text:span>H</text:p>',
        style("Parent", "paragraph", 'fo:font-size="18pt" fo:font-family="Arial" style:text-underline-style="solid" style:text-underline-type="single"') + style("Child", "paragraph", "", "Parent") + style("On", "text", 'fo:font-size="18pt" style:text-underline-style="solid" style:text-underline-type="single"') + style("Off", "text", reset));
      const {body, paths} = await convert(input, route);
      assert.ok(new Set(body.filter(g => g.unicode === "G").map(g => g.baselineY)).size > 1, "decorated run wraps");
      for (const glyph of body.filter(g => g.unicode !== " ")) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
        });
        assert.equal(strokes.length, Number("ACEG".includes(glyph.unicode)), glyph.unicode);
      }
    });
  }
}

for (const failure of ["budget", "cancel"] as const) it(`preserves source and existing PDF on cell underline ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/odp-explicit-underline-color/format-reduced-underline-table-008000.odp", import.meta.url))), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel underlined cell"));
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
