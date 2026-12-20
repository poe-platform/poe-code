import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM baselines, in points
// from the top of the page: size, final note baseline, ordinary body baseline.
const cases = [
  ["Arial", [[8, 718.3, 79.5], [9, 718.1, 80.45], [9.5, 718.0, 80.9], [10, 717.9, 81.4], [10.5, 717.75, 81.85], [11, 717.65, 82.3], [11.5, 717.55, 82.8], [12, 717.45, 83.25], [13, 717.2, 84.2], [14, 717.05, 85.15], [16, 716.6, 87.05], [18, 716.2, 88.9], [20, 715.75, 90.75], [24, 714.95, 94.55]]],
  ["Times New Roman", [[8, 718.3, 79.5], [9, 718.05, 80.4], [9.5, 717.9, 80.85], [10, 717.8, 81.35], [10.5, 717.7, 81.8], [11, 717.6, 82.25], [11.5, 717.5, 82.75], [12, 717.4, 83.2], [13, 717.2, 84.15], [14, 717.0, 85.1], [16, 716.55, 86.95], [18, 716.1, 88.8], [20, 715.7, 90.7], [24, 714.8, 94.4]]],
  ["Courier New", [[8, 717.6, 78.65], [9, 717.3, 79.5], [9.5, 717.15, 79.9], [10, 717.0, 80.35], [10.5, 716.85, 80.75], [11, 716.7, 81.15], [11.5, 716.55, 81.6], [12, 716.4, 82.0], [13, 716.1, 82.85], [14, 715.8, 83.65], [16, 715.15, 85.3], [18, 714.6, 87.0], [20, 714.0, 88.65], [24, 712.8, 92.0]]],
] as const;

function fixture(family: string, size: number) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r><w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="footnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:style></w:styles>`,
    "word/footnotes.xml": `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="-1" w:type="separator"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="0" w:type="continuationSeparator"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>NOTE TEXT</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

async function convert(input: Uint8Array, route: "sync" | "async" | "command" | "file") {
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

for (const [family, sizes] of cases) for (const [size, noteY, bodyY] of sizes)
  it(`maps final footnote descent for ${family} ${size}pt`, async () => {
    const {glyphs} = await convert(fixture(family, size), "sync");
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before 1 after1NOTE TEXT");
    assert.ok(Math.abs(792 - glyphs[0]!.baselineY - bodyY) < 0.0001, "body baseline");
    for (const glyph of glyphs.slice(14)) {
      assert.ok(Math.abs(792 - glyph.baselineY - noteY) < 0.0001,
        `note ${glyph.unicode}: expected ${noteY}, got ${792 - glyph.baselineY}`);
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName, family === "Arial" ? "LiberationSans" : family === "Times New Roman" ? "LiberationSerif" : "LiberationMono");
    }
  });

for (const route of ["command", "async", "file"] as const)
  it(`retains the mapped footnote baseline through ${route}`, async () => {
    const {glyphs} = await convert(fixture("Times New Roman", 10), route);
    for (const glyph of glyphs.slice(14)) assert.ok(Math.abs(792 - glyph.baselineY - 717.8) < 0.0001);
  });

// Recorded mixed default-label/Arial controls: the Carlito label supplies
// the deepest descent even though the ordinary note text uses another face.
for (const [size, noteY] of [[11, 609.25], [14, 608.5]] as const)
  it(`maps the shaped mixed-face note descent at ${size}pt`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-footnote-descent/default-label-${size}.docx`, import.meta.url)));
    const {glyphs} = await convert(input, "sync");
    assert.equal(glyphs.map(g => g.unicode).join(""), "Body11Note");
    for (const glyph of glyphs.slice(5)) assert.ok(Math.abs(792 - glyph.baselineY - noteY) < 0.0001,
      `note ${glyph.unicode}: expected ${noteY}, got ${792 - glyph.baselineY}`);
    assert.equal(glyphs[5]!.fontName, "Carlito-Regular");
    assert.equal(glyphs[6]!.fontName, "LiberationSans");
  });
