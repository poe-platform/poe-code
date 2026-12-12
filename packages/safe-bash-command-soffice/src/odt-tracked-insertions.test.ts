import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    const bars = paths.filter(path => {
      const [a, b] = path.segments;
      return a?.kind === "move" && b?.kind === "line" && a.x === b.x && a.y !== b.y;
    });
    return {height: pdf.getPage(0).height, body: glyphs, paths: paths.filter(path => !bars.includes(path)), bars};
  } finally { await fs.destroy(); }
}

const changes = '<text:tracked-changes><text:changed-region text:id="i"><text:insertion/></text:changed-region><text:changed-region text:id="f"><text:format-change/></text:changed-region></text:tracked-changes>';
const start = '<text:change-start text:change-id="i"/>';
const end = '<text:change-end text:change-id="i"/>';

// Recorded LibreOffice WASM 24.8.8.0.0: frame left 54pt, bars at 46.95pt,
// first line top 54pt, line height 13.8pt, black stroke width 0.1pt.
for (const route of ["command", "file"] as const) for (const [name, count] of [
  ["odt-review-plain", 0], ["odt-review-insertion", 1], ["odt-review-deletion", 1],
  ["odt-review-wrap/odt-review-next-insertion-wrapped", 14],
  ["odt-review-wrap/odt-review-next-deletion-wrapped", 14],
  ["odt-review-wrap/odt-review-next-insertion-two", 2],
  ["odt-review-wrap/odt-review-next-deletion-two", 2]
] as const) {
  it(`paints only changed line margin bars: ${name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.odt`, import.meta.url)));
    const {height, body, bars} = await convert(input, route);
    assert.equal(bars.length, count);
    for (const [index, bar] of bars.entries()) {
      const [a, b] = bar.segments;
      assert.ok(a?.kind === "move" && b?.kind === "line");
      assert.ok(Math.abs(a.x - 46.95) < 0.1);
      assert.ok(Math.abs(height - a.y - (54 + index * 13.8)) < 0.1);
      assert.ok(Math.abs(height - b.y - (54 + (index + 1) * 13.8)) < 0.1);
      assert.ok(Math.abs(bar.strokeWidth - 0.1) < 0.001);
      assert.deepEqual(bar.strokeColor, {r: 0, g: 0, b: 0});
    }
    assert.ok(body.map(g => g.unicode).join("").includes("Second body paragraph."));
  });
}

it("anchors revision bars to the page text frame, independent of paragraph indentation", async () => {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${changes}<text:p text:style-name="Indented">${start}Changed${end}<text:line-break/>Plain line</text:p><text:p>Plain paragraph</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Indented" style:family="paragraph"><style:paragraph-properties fo:margin-left="24pt" fo:text-indent="12pt"/><style:text-properties fo:font-size="12pt" fo:font-family="Arial"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="90pt" fo:margin-top="72pt" fo:margin-right="54pt" fo:margin-bottom="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="page"/></office:master-styles></office:document-styles>`)
  });
  const {height, body, bars} = await convert(input, "command");
  assert.equal(bars.length, 1);
  const [a, b] = bars[0]!.segments;
  assert.ok(a?.kind === "move" && b?.kind === "line");
  assert.ok(Math.abs(a.x - 82.95) < 0.1);
  assert.ok(Math.abs(height - a.y - 72) < 0.1);
  assert.ok(Math.abs(height - b.y - 85.8) < 0.1);
  assert.equal(body[0]!.matrix[4], 126);
  assert.equal(body.map(g => g.unicode).join(""), "ChangedPlain linePlain paragraph");
});

for (const route of ["command", "file"] as const) {
  it(`underlines only the supplied tracked insertion (${route})`, async () => {
    const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-review-${name}.odt`, import.meta.url))), route);
    const plain = await load("plain"), marked = await load("insertion");
    assert.equal(plain.paths.length, 0);
    assert.equal(marked.body.map(g => g.unicode).join(""), "Before INSERTED MARKER after.Second body paragraph.");
    assert.ok(marked.paths.length > 0);
    const starts = marked.paths.flatMap(path => path.segments.filter(s => s.kind === "move").map(s => s.x));
    const ends = marked.paths.flatMap(path => path.segments.filter(s => s.kind === "line").map(s => s.x));
    assert.ok(Math.abs(Math.min(...starts) - marked.body[7]!.matrix[4]) < 0.001);
    assert.ok(Math.abs(Math.max(...ends) - marked.body[22]!.matrix[4] - marked.body[22]!.advanceWidth) < 0.001);
    for (const path of marked.paths) {
      const [a, b] = path.segments;
      assert.ok(a?.kind === "move" && b?.kind === "line");
      assert.ok(a.x >= 92.6 && b.x <= 211.6);
      assert.ok(Math.abs(marked.height - a.y - 66.55) < 0.001);
    }
  });
  it(`keeps insertion underlines across wrapping, spans and paragraphs (${route})`, async () => {
    const input = document(changes + '<text:p>A' + start + '<text:span>' + 'I '.repeat(100) + '</text:span></text:p><text:p>III' + end + 'B<text:change-start text:change-id="f"/>C<text:change-end text:change-id="f"/>D</text:p>', "");
    const {body, paths} = await convert(input, route);
    assert.equal(body.map(g => g.unicode).join("").split(" ").join(""), 'A' + 'I'.repeat(103) + 'BCD');
    assert.ok(new Set(body.map(g => g.baselineY)).size >= 3);
    for (const glyph of body.filter(g => g.unicode !== " ")) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = paths.filter(path => {
        const [a, b] = path.segments;
        return a?.kind === "move" && b?.kind === "line" && a.x < middle && b.x > middle && a.y < glyph.baselineY && a.y > glyph.baselineY - 3;
      });
      assert.equal(strokes.length, Number(glyph.unicode === "I"), glyph.unicode);
    }
  });
}

// Recorded LibreOffice WASM 24.8.8.0.0 geometry, including the changed space
// at each soft wrap. Author colors and margin change bars are independent.
const recorded: {name: string; strokes: number[][]; lines: [number, string][]}[] = JSON.parse(await readFile(new URL("./fixtures/odt-review-wrap/strokes.json", import.meta.url), "utf8"));
for (const route of ["command", "file"] as const) for (const fixture of recorded) {
  it(`preserves complete revision stroke extents: ${fixture.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-review-wrap/${fixture.name}.odt`, import.meta.url)));
    const {height, body, paths} = await convert(input, route);
    const lines = new Map<number, string>();
    for (const glyph of body) {
      const y = Math.round((height - glyph.baselineY) * 100) / 100;
      lines.set(y, (lines.get(y) ?? "") + glyph.unicode);
    }
    assert.deepEqual([...lines].map(([y, text]) => [y, text.trimEnd()]), fixture.lines);
    const strokes = new Map<number, {left: number; right: number}>();
    for (const path of paths) {
      const [a, b] = path.segments;
      assert.ok(a?.kind === "move" && b?.kind === "line" && a.y === b.y);
      const y = Math.round((height - a.y) * 100) / 100;
      const expected = fixture.strokes.find(stroke => stroke[0] === y);
      assert.ok(expected, `unexpected decoration at ${y}`);
      assert.ok(Math.abs(path.strokeWidth - expected[1]!) < 0.001);
      const line = strokes.get(y);
      if (line) {
        assert.ok(Math.abs(a.x - line.right) < 0.001, "decoration remains continuous");
        line.right = b.x;
      } else strokes.set(y, {left: a.x, right: b.x});
    }
    assert.equal(strokes.size, fixture.strokes.length);
    for (const [y, , left, right] of fixture.strokes) {
      const actual = strokes.get(y!)!;
      assert.ok(Math.abs(actual.left - left!) < 0.2, `stroke start at ${y}: ${actual.left} versus ${left}`);
      assert.ok(Math.abs(actual.right - right!) < 0.2, `stroke end at ${y}: ${actual.right} versus ${right}`);
    }
  });
}

for (const route of ["command", "file"] as const) it(`decorates a wrap space only when the insertion includes it (${route})`, async () => {
  const word = "W".repeat(42), tail = "unchanged words";
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:default-style>';
  const plain = await convert(document(`<text:p>${word} ${tail}</text:p>`, styles), route);
  assert.equal(plain.paths.length, 0);
  assert.equal(new Set(plain.body.map(g => g.baselineY)).size, 2);
  const authored = await convert(document(`<text:p><text:span text:style-name="On">${word} </text:span>${tail}</text:p>`, styles +
    '<style:style style:name="On" style:family="text"><style:text-properties style:text-underline-style="solid"/></style:style>'), route);
  for (const changedSpace of [false, true]) {
    const body = changes + `<text:p>${start}${word}${changedSpace ? " " + end : end + " "}${tail}</text:p>`;
    const marked = await convert(document(body, styles), route);
    assert.deepEqual(marked.body, plain.body, "decorations preserve all glyphs and positions");
    if (changedSpace) assert.deepEqual(marked.paths, authored.paths, "authored and revision underlines retain the same selected wrap space");
    const last = marked.body[41]!, space = marked.body.find(g => g.unicode === " ")!;
    const right = last.matrix[4] + last.advanceWidth + (changedSpace ? space.advanceWidth : 0);
    const endpoints = marked.paths.map(path => {
      const segment = path.segments[1];
      assert.ok(segment?.kind === "line");
      assert.ok(Math.abs(segment.y - last.baselineY + 1.3) < 0.001);
      return segment.x;
    });
    assert.ok(Math.abs(Math.max(...endpoints) - right) < 0.001);
  }
});
