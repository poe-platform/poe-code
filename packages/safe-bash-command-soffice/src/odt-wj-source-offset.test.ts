import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, renderDisplayListToBitmap } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import recorded from "./fixtures/odt-wj-source-offset/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.odt", input], ["/output/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const sample of recorded) it(`preserves synchronous source offsets, recorded positions and lines: ${sample.file}`, async () => {
  const input = await readFile(new URL(`./fixtures/odt-wj-source-offset/${sample.file}`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const page = convert(input), lines = new Map<number, string>();
  for (const glyph of page.glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.ok(page.glyphs.every(glyph => glyph.unicode !== "\u2060"));
  const visible = page.glyphs.filter(glyph => glyph.unicode !== " ");
  assert.equal(visible.length, sample.glyphs.length);
  for (const [index, glyph] of visible.entries()) {
    const [character, origin, font, size, color] = sample.glyphs[index]!;
    assert.equal(glyph.unicode, character);
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, size);
    assert.deepEqual(Object.values(glyph.color).map(value => Math.round(value * 255)), color);
    assert.ok(Math.abs(glyph.matrix[4] - (origin as number[])[0]!) < 0.0001, `glyph ${index} x: ${glyph.matrix[4]}, expected ${origin}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - (origin as number[])[1]!) < 0.0001, `glyph ${index} y`);
  }
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.lines);
});

for (const sample of recorded.filter(sample => sample.ink)) it(`matches recorded visible ink after a joined blank: ${sample.file}`, async () => {
  const input = await readFile(new URL(`./fixtures/odt-wj-source-offset/${sample.file}`, import.meta.url));
  const bitmap = renderDisplayListToBitmap(convert(input), {scale: 2, cropRect: sample.ink!.window});
  let left = bitmap.width, right = -1;
  for (let y = 0; y < bitmap.height; y++) for (let x = 0; x < bitmap.width; x++) {
    if (bitmap.data[(y * bitmap.width + x) * 4]! < 200) { left = Math.min(left, x); right = Math.max(right, x); }
  }
  assert.deepEqual([left, right], sample.ink!.columns);
});

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, width: number, family: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Narrow" style:family="paragraph"><style:paragraph-properties fo:margin-right="${504 - width}pt"/></style:style><style:style style:name="Red" style:family="text"><style:text-properties fo:color="#CC0000" style:text-line-through-style="solid"/></style:style><style:style style:name="Blue" style:family="text"><style:text-properties fo:color="#0000CC"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Narrow">${body}</text:p><text:p>Reset</text:p><text:p text:style-name="Narrow">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="12pt"/><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/></style:default-style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}

for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const width of [31.9, 32, 32.1, 40, 65.3, 65.4, 200])
it(`keeps repeated source words and joined groups across formatting boundaries: ${family} ${width}pt`, () => {
  const text = "Keep Alpha\u2060 Beta\u2060 Beta\u2060 Beta";
  const plain = convert(document(text, width, family));
  const whole = convert(document('Keep Alpha\u2060 <text:span text:style-name="Red">Beta\u2060 </text:span><text:span text:style-name="Blue">Beta\u2060 </text:span>Beta', width, family));
  const split = convert(document('Keep <text:span>Alpha</text:span><text:span>\u2060</text:span><text:span> </text:span><text:span text:style-name="Red"><text:span>Be</text:span>ta<text:span>\u2060</text:span><text:span> </text:span></text:span><text:span text:style-name="Blue">Be<text:span>ta</text:span><text:span>\u2060 </text:span></text:span><text:span>Be</text:span>ta', width, family));
  const visible = (page: typeof plain) => page.glyphs.filter(glyph => glyph.unicode !== " ");
  const expected = "KeepAlphaBetaBetaBetaResetKeepAlphaBetaBetaBeta";
  for (const page of [plain, whole, split]) {
    assert.equal(visible(page).map(glyph => glyph.unicode).join(""), expected);
    assert.ok(page.glyphs.every(glyph => glyph.matrix.every(Number.isFinite)));
  }
  const colored = visible(whole), divided = visible(split), control = visible(plain);
  for (const [index, glyph] of colored.entries()) {
    const local = index < 21 ? index : index - 26;
    const color = local >= 9 && local < 13 ? {r: 0.8, g: 0, b: 0} : local >= 13 && local < 17 ? {r: 0, g: 0, b: 0.8} : {r: 0, g: 0, b: 0};
    assert.deepEqual(glyph.color, color, `source color at ${index}`);
    assert.deepEqual(divided[index]!.color, color, `split source color at ${index}`);
    for (const other of [divided[index]!, control[index]!]) {
      assert.equal(glyph.unicode, other.unicode);
      assert.equal(glyph.fontName, other.fontName);
      assert.equal(glyph.fontSize, other.fontSize);
      assert.equal(glyph.baselineY, other.baselineY);
      if (other === divided[index]) assert.ok(Math.abs(glyph.matrix[4] - other.matrix[4]) < 0.06, `equivalent source origin at ${index}: ${glyph.matrix[4]} / ${other.matrix[4]}`);
    }
  }
  assert.ok(whole.paths.length > 0, "real strike formatting survives wrapping");
  assert.ok(split.paths.length > 0, "equivalent nested formatting survives wrapping");
});

it("keeps synchronous source and previous output intact if serialization fails after joined-blank painting", t => {
  const input = document("Alpha\u2060 Beta\u2060 Beta", 32, "Arial"), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/output/input.pdf", previous]]);
  let painted = false;
  t.mock.method(PdfDocument.prototype, "save", function(this: PdfDocument) {
    const visible = this.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode !== " ").map(glyph => glyph.unicode).join("");
    assert.equal(visible, "AlphaBetaBetaResetAlphaBetaBeta");
    painted = true;
    throw new Error("serialization failed");
  });
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(painted, true);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("serialization failed"));
  assert.equal(result.stdout, "");
  assert.deepEqual([...files], [["/input.odt", original], ["/output/input.pdf", previous]]);
});

it("consumes the wrapped joined blank without painting it or losing the following source style", () => {
  const page = convert(document('Keep Alpha\u2060<text:span text:style-name="Red"> </text:span><text:span text:style-name="Blue">Beta</text:span>', 32, "Arial"));
  const lines = new Map<number, (typeof page.glyphs)[number][]>();
  for (const glyph of page.glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  const betaLines = [...lines.values()].filter(line => line.some(glyph => glyph.unicode === "B"));
  assert.equal(betaLines.length, 2);
  for (const line of betaLines) {
    assert.equal(line.map(glyph => glyph.unicode).join(""), "Beta");
    assert.ok(line.every(glyph => glyph.color.b === 0.8 && glyph.color.r === 0));
    assert.ok(Math.abs(line[0]!.matrix[4] - 54.1) < 0.0001);
  }
  assert.equal(page.glyphs.filter(glyph => glyph.unicode === " " && glyph.color.r === 0.8).length, 0);
});
