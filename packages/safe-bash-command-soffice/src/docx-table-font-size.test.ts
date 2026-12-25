import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFDocument, StandardFonts} from "pdf-lib";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";

const run = (text: string, size?: number, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Helvetica"/><w:kern w:val="0"/>${size === undefined ? "" : `<w:sz w:val="${size * 2}"/>`}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr>${text}</w:p>`;
function fixture(content: string, styles = "", width = 8000) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:fill="FFFFFF"/></w:tcPr>${content}</w:tc></w:tr><w:tr><w:tc><w:tcPr><w:shd w:fill="FFFFFF"/></w:tcPr>${paragraph(run("NEXT"))}</w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
  });
}
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const bytes = route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    return {display: pdf.getPage(0).evaluateDisplayList(), independent: await PDFDocument.load(bytes)};
  } finally {await fs.destroy();}
}
for (const route of ["command", "sync"]) {
  it(`preserves the attached 24pt table run (${route})`, async () => {
    const {display} = await convert(new Uint8Array(await readFile(new URL("./fixtures/table-font-size.docx", import.meta.url))), route);
    const target = display.glyphs.filter(g => g.fontSize === 24);
    assert.equal(target.map(g => g.unicode).join(""), "Sized cell", "authored 24pt cell text must survive export");
  });
  for (const properties of ["", '<w:jc w:val="right"/>']) it(`preserves adjacent mixed cell sizes and advances (${route}, ${properties})`, async () => {
    // Keep the mixed-size geometry control independent of the implicit document size.
    const parts = [["é", 10, StandardFonts.Helvetica], ["BIG", 24, StandardFonts.HelveticaBold], ["tiny", 6.5, StandardFonts.HelveticaOblique], ["end", 10, StandardFonts.Helvetica]] as const;
    const {display, independent} = await convert(fixture(paragraph(run("é", 10) + run("BIG", 24, "<w:b/>") + run("tiny", 6.5, "<w:i/>") + run("end", 10), properties)), route);
    const glyphs = display.glyphs.slice(0, -4);
    assert.equal(glyphs.map(g => g.unicode).join(""), "éBIGtinyend");
    let offset = 0, x = glyphs[0]!.matrix[4];
    for (const [text, size, name] of parts) {
      // Writer places each formatting portion on its twip grid.
      x = Math.round(x * 20) / 20;
      const font = await independent.embedFont(name);
      for (const character of text) {
        const glyph = glyphs[offset++]!;
        assert.equal(glyph.fontSize, size);
        assert.equal(glyph.fontName, name);
        assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
        assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002, `${character}: ${glyph.matrix[4]}, expected ${x}`);
        x += font.widthOfTextAtSize(character, size);
      }
    }
    const frame = display.paths[0]!.segments[0]!;
    assert.equal(frame.kind, "rect");
    if (frame.kind !== "rect") throw new Error("Missing table frame");
    assert.ok(frame.height > 22, "large text grows the row");
    assert.ok(glyphs.every(g => g.bbox[1] >= frame.y && g.bbox[3] <= frame.y + frame.height), "all glyphs fit inside the row");
    // The painted final glyph can extend by one twip past the rounded portion advance.
    if (properties) assert.ok(Math.abs(x - (frame.x + frame.width - 5.4 + 0.1)) < 0.051, `right alignment uses authored sizes: ${x}`);
  });
  it(`resolves document, paragraph and character size inheritance (${route})`, async () => {
    const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="28"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style><w:style w:type="character" w:styleId="Char"><w:name w:val="Char"/><w:rPr><w:sz w:val="48"/></w:rPr></w:style>';
    const {display} = await convert(fixture(paragraph(run("D")) + paragraph(run("P") + run("C", undefined, '<w:rStyle w:val="Char"/>') + run("S", 8), '<w:pStyle w:val="Child"/>'), styles), route);
    assert.deepEqual(display.glyphs.slice(0, 4).map(g => [g.unicode, g.fontSize]), [["D", 14], ["P", 20], ["C", 24], ["S", 8]]);
    assert.ok(display.glyphs[0]!.bbox[1] > display.glyphs[1]!.bbox[3], "paragraphs do not overlap");
  });
  for (const properties of ["", '<w:jc w:val="center"/>']) it(`wraps large cell text and grows rows without clipping (${route}, ${properties})`, async () => {
    const {display} = await convert(fixture(paragraph(run("WW WW WW", 24), properties), "", 2000), route);
    const glyphs = display.glyphs.slice(0, -4).filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), "WWWWWW");
    assert.ok(glyphs.every(g => g.fontSize === 24 && g.bbox[0] >= 59.4 && g.bbox[2] <= 148.602));
    const lines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.equal(lines.length, 3);
    assert.ok(lines[0]! - lines[1]! >= 24 && lines[1]! - lines[2]! >= 24);
    const next = display.glyphs.at(-4)!;
    assert.ok(glyphs.every(g => g.bbox[1] > next.bbox[3]));
  });
}

for (const route of ["command", "sync"]) for (const properties of ["", '<w:jc w:val="left"/>'])
it(`keeps mixed-size wrapped lines separate (${route}, ${properties})`, async () => {
  const {display} = await convert(fixture(paragraph(run("small ", 6.5) + run("WW WW WW", 24, "<w:b/>") + run(" end", 8, "<w:i/>"), properties), "", 2000), route);
  const glyphs = display.glyphs.slice(0, -4).filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), "smallWWWWWWend");
  assert.deepEqual(glyphs.map(g => g.fontSize), [...Array<number>(5).fill(6.5), ...Array<number>(6).fill(24), ...Array<number>(3).fill(8)]);
  const lines = new Map<number, typeof glyphs>();
  for (const glyph of glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  let previousBottom = Infinity;
  for (const line of lines.values()) {
    assert.ok(line.every(g => g.bbox[0] >= 59.4 && g.bbox[2] <= 148.602 && g.bbox[3] < previousBottom));
    previousBottom = Math.min(...line.map(g => g.bbox[1]));
  }
});

for (const failure of ["output limit", "cancel publication"]) it(`keeps sized table source and destination atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = fixture(paragraph(run("Sized cell", 24))), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});


it("keeps a picture and following large text inside the same cell", async () => {
  const drawing = '<w:p><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:inline><wp:extent cx="457200" cy="457200"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r></w:p>';
  const entries = Object.fromEntries(readZipArchiveEntries(fixture(drawing + paragraph(run("Large", 24)))));
  entries["word/_rels/document.xml.rels"] = new TextEncoder().encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>');
  entries["word/media/image.png"] = encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)});
  const {display} = await convert(createStoredZipArchive(entries), "command");
  assert.equal(display.images.length, 1);
  const frame = display.paths[0]!.segments[0]!;
  assert.equal(frame.kind, "rect");
  if (frame.kind !== "rect") throw new Error("Missing table frame");
  const glyphs = display.glyphs.slice(0, 5);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Large");
  assert.ok(glyphs.every(g => g.fontSize === 24 && g.bbox[1] >= frame.y));
  const image = display.images[0]!;
  assert.ok(glyphs.every(g => g.bbox[3] < image.matrix[5]), "large text follows the image without overlap");
});
