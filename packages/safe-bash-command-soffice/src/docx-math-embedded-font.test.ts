import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, dictGet, measureStandard14TextWidth, parseTrueTypeFont, resolvePageFonts } from "@poe-code/pdf-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { calcSerifFontData } from "./calc-serif-font-data.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const route of ["command", "async", "sync"] as const)
it(`embeds the resolved equation serif outlines and compatible advances (${route})`, async () => {
  const expression = "xfjW0123456789";
  const prose = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="32"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    prose("Before") + `<m:oMath><m:r><m:t>${expression}+x</m:t></m:r></m:oMath>` + prose("After") + '</w:p></w:body></w:document>')});
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const page = pdf.getPage(0), resources = pdf.cos.resolve(dictGet(page.pageDict, "Resources"));
    const fonts = [...resolvePageFonts(pdf.cos, resources?.kind === "dict" ? resources : undefined).values()];
    // Buffered output may paint prose before equations; compare their page order.
    const glyphs = [...page.evaluateDisplayList().glyphs].sort((a, b) => a.matrix[4] - b.matrix[4]);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `Before${expression}+xAfter`);
    assert.equal(pdf.extractText("logical").trim().replaceAll(" ", ""), `Before${expression}+xAfter`);
    const math = glyphs.slice(6, -5);
    for (const [style, text] of [["Italic", "xfjW"], ["Regular", "0123456789"]] as const) {
      const name = style === "Italic" ? "LiberationSerif-Italic" : "LiberationSerif";
      const font = fonts.find(font => font.baseFont === name)?.embeddedTrueType;
      assert.ok(font, `${name} must contain an embedded TrueType font`);
      const bundled = parseTrueTypeFont(readZipArchiveEntries(Uint8Array.from(atob(calcSerifFontData[style].zip), char => char.charCodeAt(0))).get("font.ttf")!);
      for (const character of text) {
        const glyph = math.find(glyph => glyph.unicode === character)!;
        assert.equal(glyph.fontName, name);
        assert.equal(glyph.fontSize, 12);
        const outline = font.getGlyphOutline(character.codePointAt(0)!);
        assert.ok(outline.length > 0);
        assert.deepEqual(outline, bundled.getGlyphOutline(character.codePointAt(0)!), `${character} uses the bundled outline`);
        assert.ok(glyph.outline?.segments.length, `${character} paints its outline`);
        const advance = measureStandard14TextWidth(character, style === "Italic" ? "Times-Italic" : "Times-Roman", 12);
        assert.ok(Math.abs(glyph.bbox[2] - glyph.bbox[0] - advance) < 0.002);
      }
    }
    for (let index = 1; index < expression.length; index++) {
      const previous = math[index - 1]!;
      assert.ok(Math.abs(math[index]!.matrix[4] - previous.bbox[2]) < 0.002, "relative advances are preserved");
    }
    assert.equal(math.at(-2)!.fontName, "OpenSymbol");
    assert.ok(fonts.find(font => font.baseFont === "OpenSymbol")?.embeddedTrueType);
    assert.ok([...glyphs.slice(0, 6), ...glyphs.slice(-5)].every(glyph => glyph.fontName === "LiberationSerif" && glyph.fontSize === 16));
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
