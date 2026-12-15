import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {docxNotoSerifFontData} from "./docx-noto-serif-font-data.js";
import {docxCaladeaFontData} from "./docx-caladea-font-data.js";

const encode = (text: string) => new TextEncoder().encode(text);
const styles = {regular: "", bold: "<w:b/>", italic: "<w:i/>", bolditalic: "<w:b/><w:i/>"};
const text = "AgAAAAiiiiMixAb12";
// Recorded @matbee/libreoffice-converter 2.7.2 WASM outputs for Caladea/Cambria
// and the Noto Serif fallback used by Aptos/Aptos Display.
// Each row contains the three baselines from page top and the first line's glyph Xs.
const records = JSON.parse(readFileSync(new URL("./fixtures/serif-metrics.json", import.meta.url), "utf8")) as {
  family: string; size: number; style: keyof typeof styles; font: string; baselines: number[]; x: number[];
}[];
function source(row: typeof records[number]) {
  const paragraph = `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${row.family}" w:hAnsi="${row.family}"/><w:sz w:val="${row.size * 2}"/><w:kern w:val="0"/>${styles[row.style]}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph.repeat(3)}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`)});
}
function check(bytes: Uint8Array, row: typeof records[number]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.height, 792);
  assert.equal(page.width, 612);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text.repeat(3));
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(glyph.fontName?.endsWith(row.font), glyph.fontName);
    assert.equal(glyph.fontSize, row.size);
    assert.ok(Math.abs(792 - glyph.baselineY - row.baselines[Math.floor(index / text.length)]!) < 0.001, `baseline ${index}: ${792 - glyph.baselineY}`);
    // Independent TJ rounding leaves coordinate differences below 0.033pt
    // (even in some pixel-exact cases). Font widths must not hide them.
    const tolerance = 0.033;
    assert.ok(Math.abs(glyph.matrix[4] - row.x[index % text.length]!) < tolerance, `x ${index}: ${glyph.matrix[4]}`);
  }
}
for (const row of records) it(`matches recorded ${row.family} ${row.size}pt ${row.style} font metrics`, async () => {
  const fs = createMemoryFuseFileSystem(), input = source(row);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    check(await readFuseFile(fs, "/output/input.pdf"), row);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});
it("uses the same Caladea assets through the synchronous wrapper", () => {
  const row = records.find(row => row.family === "Cambria" && row.size === 24 && row.style === "regular")!;
  const input = source(row), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/input.pdf")!, row);
  assert.deepEqual(files.get("/input.docx"), input);
});
// SHA256 of the unmodified cros-extra 20130214 fonts, independently downloaded
// from LibreOffice; identical to the four fonts in the reference WASM soffice.data.
const hashes = {
  Regular: "d2f6cad33f191e65b68bd74e6d4f7708080a41b32db635866109df3090265d91",
  Bold: "74eda4fc5ffba0d8dc4aa76d41499f5ab76168d9ed6141c6417064c6244db9b6",
  Italic: "9c968bf60ba1e851cdfea77c71e3540c57792f77482dd241acc29d1425569c4e",
  BoldItalic: "f47a35ad6cd0efa9914d93f9d03c93e30c55da43674bccfabac73b3c0d522c01"
};
for (const style of Object.keys(hashes) as (keyof typeof hashes)[]) it(`embeds the unmodified cros-extra Caladea ${style} face`, () => {
  const data = docxCaladeaFontData[style];
  const bytes = readZipArchiveEntries(Uint8Array.from(atob(data.zip), char => char.charCodeAt(0))).get("font.ttf")!;
  assert.equal(bytes.length, data.size);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), hashes[style]);
});

// LibreOffice NotoSerif-v2.015.zip, NotoSerif/hinted/ttf: byte-identical to the
// reference WASM's fonts. The archive's unhinted faces are different assets.
const notoHashes = {
  Regular: "19e72cd8d595fae5bd74a5206f5d938512e1183d4fed7abb1ec1be1d7efa5f88",
  Bold: "96656aa5cec8f1d6fd0e804c1fad397e1a1cfa082e6642124e0bda68cd8363ce",
  Italic: "749e80e313ef711f9373c6cce17c72297ef05490b3dcda7967d1d5d90bf1183f",
  BoldItalic: "c710c5b9cf354ae46e7a10472a08019b28220fafeb5887a482a76856f8f6fc0b"
};
for (const style of Object.keys(notoHashes) as (keyof typeof notoHashes)[]) it(`embeds the unmodified hinted Noto Serif 2.015 ${style} face`, () => {
  const data = docxNotoSerifFontData[style];
  const bytes = readZipArchiveEntries(Uint8Array.from(atob(data.zip), char => char.charCodeAt(0))).get("font.ttf")!;
  assert.equal(bytes.length, data.size);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), notoHashes[style]);
});
