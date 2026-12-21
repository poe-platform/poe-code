import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

async function convert(input: Uint8Array, mode: "command" | "sync", archival = false) {
  const args = ["--headless", "--convert-to", archival ? 'pdf:writer_pdf_Export:{"SelectPdfVersion":1}' : "pdf", "--outdir", "/", "/input.docx"];
  if (mode === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const mode of ["command", "sync"] as const) {
  for (const font of ["calibri", "arial"]) for (const width of ["font", "wrap98"])
  it(`matches the supplied ${font} ${width} DOCX metrics (${mode})`, async () => {
    const pdf = await convert(readFileSync(new URL(`./fixtures/run-fonts/docx-${width}-${font}.docx`, import.meta.url)), mode);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), "Fontmetricmarker");
    assert.ok(glyphs.every(g => g.fontSize === 12));
    assert.ok(glyphs.every(g => g.fontName?.endsWith(font === "calibri" ? "Carlito-Regular" : "LiberationSans")));
    assert.equal(new Set(glyphs.map(g => g.baselineY)).size, width === "wrap98" && font === "arial" ? 2 : 1);
    if (width === "font") {
      // Independent LibreOffice WASM PDF measurements supplied with the fixture.
      const end = glyphs.at(-1)!;
      // Unshaped bundled advances differ from WASM by about 0.13pt.
      assert.ok(Math.abs(end.matrix[4] + end.advanceWidth - glyphs[0]!.matrix[4] - (font === "calibri" ? 94.19 : 100.68)) < 0.2);
    }
  });

  for (const selection of ["direct", "style", "theme"]) for (const archival of [false, true])
  it(`preserves Calibri variants, line height and pagination via ${selection} (PDF/A=${archival}, ${mode})`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const font = selection === "theme" ? '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/>' : '<w:rFonts w:ascii="Calibri Light" w:hAnsi="Calibri Light"/>';
    const variants = [["", "Regular"], ["<w:b/>", "Bold"], ["<w:i/>", "Italic"], ["<w:b/><w:i/>", "BoldItalic"]];
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:spacing w:line="240"/></w:pPr>${variants.map(([properties]) => `<w:r><w:rPr>${selection === "style" ? '<w:rStyle w:val="Font"/>' : font}<w:sz w:val="24"/>${properties}</w:rPr><w:t>Marker</w:t><w:br/></w:r>`).join("")}</w:p><w:sectPr><w:pgSz w:w="4840" w:h="4000"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`),
      "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="character" w:styleId="Font"><w:name w:val="Font"/><w:rPr>${font}</w:rPr></w:style></w:styles>`),
      "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
      "word/theme/theme1.xml": encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>')
    });
    const pdf = await convert(input, mode, archival);
    assert.equal(pdf.pageCount, 2);
    const pages = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs);
    const glyphs = pages.flat();
    assert.equal(glyphs.map(g => g.unicode).join(""), "Marker".repeat(4));
    variants.forEach(([, variant], index) => assert.ok(glyphs.slice(index * 6, index * 6 + 6).every(g => g.fontSize === 12 && g.fontName?.endsWith(`Carlito-${variant}`))));
    // Carlito hhea ascent 1950, descent -550, lineGap 0, units/em 2048.
    assert.ok(Math.abs(pages[0]![0]!.baselineY - pages[0]![6]!.baselineY - 12 * 2500 / 2048) < 0.002);
  });
}
