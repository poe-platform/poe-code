import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
const run = (text: string, properties = "") => `<w:r><w:rPr>${font}${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

async function convert(context: "body" | "endnote", spacing: number, background: string, route: "command" | "sync") {
  const paragraph = `<w:p>${run("Before ")}${run("HH HH", `<w:color w:val="CC0000"/><w:spacing w:val="${spacing}"/>${background}`)}${run(" After")}</w:p>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body>${context === "body" ? paragraph : `<w:p>${run("Body")}<w:r><w:endnoteReference w:id="1"/></w:r></w:p>`}<w:p>${run("Second paragraph.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1800" w:right="1800" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>',
    "word/endnotes.xml": `<w:endnotes xmlns:w="${namespace}"><w:endnote w:id="1">${paragraph}</w:endnote></w:endnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// body and endnote background unions for Arial 12 "HH HH". The +40 reference
// has a 0.05pt device-rounding seam; rectangle counts are not part of parity.
for (const route of ["command", "sync"] as const)
for (const context of ["body", "endnote"] as const)
for (const [spacing, width] of [[-20, 33.95], [0, 37.95], [40, 47.95]] as const)
it(`covers tracked spaces and the final advance in ${context} at ${spacing} twips (${route})`, async () => {
  const plain = await convert(context, spacing, "", route);
  assert.equal(plain.paths.filter(p => p.fillColor && (p.fillColor.r || p.fillColor.g || p.fillColor.b)).length, 0);
  for (const background of ['<w:highlight w:val="yellow"/>', '<w:shd w:val="clear" w:fill="FFFF00"/>', '<w:shd w:val="solid" w:color="0000FF"/>']) {
    const page = await convert(context, spacing, background, route);
    assert.equal(page.glyphs.length, plain.glyphs.length);
    page.glyphs.forEach((glyph, index) => {
      const expected = plain.glyphs[index]!;
      assert.deepEqual([glyph.unicode, glyph.color, glyph.fontName, glyph.fontSize], [expected.unicode, expected.color, expected.fontName, expected.fontSize]);
      [...glyph.matrix, glyph.advanceWidth, glyph.baselineY].forEach((value, coordinate) =>
        assert.ok(Math.abs(value - [...expected.matrix, expected.advanceWidth, expected.baselineY][coordinate]!) < 1e-9, `unchanged glyph ${index} layout`));
    });
    const paths = page.paths.filter(p => p.fillColor && (p.fillColor.r || p.fillColor.g || p.fillColor.b));
    assert.ok(paths.length > 0, "background is painted");
    const color = background.includes('"solid"') ? {r: 0, g: 0, b: 1} : {r: 1, g: 1, b: 0};
    for (const path of paths) assert.deepEqual(path.fillColor, color);
    const rects = paths.flatMap(path => path.segments.flatMap(segment => segment.kind === "rect" ? [segment] : []))
      .sort((a, b) => a.x - b.x);
    assert.ok(rects.length > 0);
    const first = rects[0]!, target = page.glyphs.find(g => g.unicode === "H")!;
    // LTR body and endnote glyphs paint 0.1pt after the layout origin.
    const origin = target.matrix[4] - 0.1;
    // Compare device-grid edges within one twip; PDF coordinates use six decimals.
    const expectedLeft = context === "body" ? Math.ceil(Math.round(origin * 20) / 2) / 10 : origin;
    assert.ok(Math.abs(first.x - expectedLeft) < 0.06, `left ${first.x}, expected ${expectedLeft}, origin ${origin}`);
    let right = first.x;
    for (const rect of rects) {
      assert.ok(rect.x <= right + 0.00001, `continuous background: gap ${rect.x - right}pt`);
      assert.ok(Math.abs(rect.height - 13.75) < 0.001, "unchanged background height");
      right = Math.max(right, rect.x + rect.width);
    }
    assert.ok(Math.abs(right - first.x - width) < 0.06, `background width ${right - first.x}, expected ${width}`);
    const lastH = page.glyphs.map(g => g.unicode).lastIndexOf("H");
    const end = page.glyphs[lastH + 1]!.matrix[4] - 0.1;
    const expectedRight = context === "body" ? (Math.floor((Math.round(origin * 20) + Math.round((end - origin) * 20) - 1) / 2) * 2 + 1) / 20 : end;
    assert.ok(Math.abs(right - expectedRight) < 0.06, "ends at the portion's paint-grid edge, including final positive tracking");
  }
});
