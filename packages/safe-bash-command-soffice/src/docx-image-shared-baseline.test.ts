import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const png = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-image-fixed-line/exact20.docx", import.meta.url)))).get("word/media/image1.png")!;
const pixels = decodePngImage(png).data;
const encode = (value: string) => new TextEncoder().encode(value);
const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) <= 0.1, `${label}: ${actual} vs ${expected}`);

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// LibreOfficeDev 24.8.8.0.0 / d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// all nine single/minimum90/exact90 pairs have the same image bottom in either
// order; following text is at 191.1pt (single) or 209.1pt (minimum90/exact90).
// Minimum54 and 150% check adjacent line metrics; the third image wraps and
// must not contribute its 108pt ascent to the preceding pair's baseline.
for (const route of ["command", "file"] as const) for (const heights of [[36, 72], [72, 36], [72, 72], [36, 72, 108], [72, 36, 36]])
  for (const [rule, line, bottom, after, leading] of [
    ["auto", 240, 169.8, 191.1, 0], ["atLeast", 1080, 169.8, 191.1, 0],
    ["atLeast", 1800, 187.8, 209.1, 0], ["exact", 1800, 169.8, 209.1, 0],
    ["auto", 360, 169.8, 198.0, 6.9]
  ] as const) for (const pageBreak of heights.length === 2 && heights[0] !== heights[1] && rule === "auto" && line === 240 ? [false, true] : [false]) {
    it(`aligns ${heights.join("/")}pt pictures by line with ${rule} ${line} (${route}, page break ${pageBreak})`, async () => {
      const drawings = heights.map(height => `<w:r><w:drawing><wp:inline distL="0"><wp:extent cx="914400" cy="${height * 12700}"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r>`).join("");
      const input = createStoredZipArchive({
        "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:pPr><w:spacing w:line="${line}" w:lineRule="${rule}"/></w:pPr>${drawings}</w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="7200" w:h="${pageBreak ? 4900 : 15840}"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
        "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>'),
        "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image1.png"/></Relationships>'),
        "word/media/image1.png": png
      });
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/doc.docx", input);
        const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
        const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
        assert.equal(pdf.pageCount, pageBreak ? 2 : 1);
        if (pageBreak) assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0, "keep the whole image line together");
        const page = pdf.getPage(pageBreak ? 1 : 0), {images, glyphs} = page.evaluateDisplayList();
        assert.equal(images.length, heights.length);
        for (const [index, image] of images.entries()) {
          assert.deepEqual(image.matrix.slice(0, 4), [72, 0, 0, heights[index]]);
          close(image.matrix[4]!, 90 + index % 2 * 81.05, `image ${index} left`);
          assert.deepEqual(image.decodedRgba, pixels);
          const wrappedHeight = rule === "exact" ? 90 : Math.max(heights[index]!, rule === "atLeast" ? line / 20 : 0) + leading;
          close(page.height - image.matrix[5]!, bottom - (pageBreak ? 25.8 : 0) + (index === 2 ? wrappedHeight : 0), `image ${index} bottom`);
        }
        close(images[0]!.matrix[5]!, images[1]!.matrix[5]!, "shared baseline");
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), pageBreak ? "After image" : "Before imageAfter image");
        const before = pdf.getPage(0);
        close(before.height - before.evaluateDisplayList().glyphs[0]!.baselineY, 83.25, "preceding baseline");
        const wrappedAdvance = heights.length === 2 ? 0 : rule === "exact" ? 90 : Math.max(heights[2]!, rule === "atLeast" ? line / 20 : 0) + leading;
        close(page.height - glyphs.find(glyph => glyph.unicode === "A")!.baselineY, after - (pageBreak ? 25.8 : 0) + wrappedAdvance, "following baseline");
      } finally {await fs.destroy();}
    });
  }
