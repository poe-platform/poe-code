import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFBool, PDFDict, PDFDocument, PDFName} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-empty-line-placement/reference.json" with {type: "json"};

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8 exports retain the full
// reference glyphs and links. Historically verified page paint binds the output;
// before glyph arrays retain non-layout paint measurements for each renderer.
for (const route of ["command", "sync"] as const) for (const expected of reference)
it(`uses inherited or authored empty-break metrics (${expected.id}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-empty-line-placement/${expected.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const authoredSpacing = ["linked-empty-double-spacing", "linked-empty-exact-30pt", "leading-double", "leading-exact30", "linked-atleast30", "leading-atleast30", "two-interior-double", "two-interior-exact30"].includes(expected.id);
  const original = input.slice(), inputPath = "/" + expected.inputName;
  const outputPath = "/output/" + expected.inputName.slice(0, -5) + ".pdf";
  const fs = createMemoryFuseFileSystem(), files = new Map([[inputPath, input]]);
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, inputPath, input);
    const args = ["--headless", "--convert-to", expected.format, "--outdir", "/output", inputPath];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get(inputPath) : await readFuseFile(fs, inputPath), original);
    const output = route === "sync" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
    const before = expected.before[route], pdf = PdfDocument.load(output), independent = await PDFDocument.load(output);
    assert.equal(pdf.pageCount, expected.reference.length);
    assert.equal(independent.catalog.has(PDFName.of("StructTreeRoot")), expected.format !== "pdf");
    if (expected.format !== "pdf") assert.equal(independent.catalog.lookup(PDFName.of("MarkInfo"), PDFDict)
      .lookup(PDFName.of("Marked"), PDFBool).asBoolean(), true);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), previous = before.pages[page]!, wanted = expected.reference[page]!;
      assert.equal(display.glyphs.length, previous.glyphs.length);
      assert.equal(display.glyphs.length, wanted.glyphs.length);
      assert.equal(display.glyphs.map(g => g.unicode).join(""), wanted.glyphs.map(g => g.unicode).join(""));
      for (const [index, glyph] of display.glyphs.entries()) {
        const old = previous.glyphs[index]!, referenceGlyph = wanted.glyphs[index]!;
        assert.equal(glyph.unicode, referenceGlyph.unicode, "reference glyph order");
        assert.ok(Math.abs(glyph.baselineY - referenceGlyph.baselineY) < 0.001,
          `page ${page}, glyph ${index}: baseline ${glyph.baselineY}, reference ${referenceGlyph.baselineY}`);
        assert.deepEqual([glyph.unicode, glyph.charCode, glyph.advanceWidth, glyph.fontSize, glyph.fontName, glyph.color, glyph.renderMode, glyph.matrix.slice(0, 5)],
          [old.unicode, old.charCode, old.advanceWidth, old.fontSize, old.fontName, old.color, undefined, old.matrix.slice(0, 5)],
          "line placement preserves glyph identity, font, paint, width and horizontal origin");
        for (const edge of [0, 2]) assert.equal(glyph.bbox[edge], old.bbox[edge]);
        for (const edge of [1, 3]) assert.ok(Math.abs((glyph.bbox[edge]! - glyph.baselineY) - (old.bbox[edge]! - old.baselineY)) < 0.000001,
          "glyph shape remains fixed relative to its baseline");
      }
      const links = display.annotations.map(({uri, rect}) => ({uri, rect})).sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
      assert.equal(links.length, wanted.links.length);
      for (const [index, link] of links.entries()) {
        assert.equal(link.uri, wanted.links[index]!.uri);
        for (const edge of [0, 1, 2, 3]) assert.ok(Math.abs(link.rect[edge]! - wanted.links[index]!.rect[edge]!) < 0.001);
      }
    }
    if (!authoredSpacing && expected.format === "pdf" && route === "command") assert.deepEqual(pdf.getPages().map(page => createHash("sha256").update(JSON.stringify({
      width: page.width, height: page.height, display: page.evaluateDisplayList()
    })).digest("hex")), "commandPagePaintSha256" in expected ? expected.commandPagePaintSha256 : undefined,
      "qualified untagged PDF preserves annotation rectangles and all paint operators");
  } finally {await fs.destroy();}
});

it("rejects an oversized empty manual line without replacing the input or previous PDF", () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>'
    + '<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>Before</w:t><w:br/></w:r>'
    + '<w:r><w:rPr><w:sz w:val="192"/></w:rPr><w:br/></w:r>'
    + '<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>After</w:t></w:r>'
    + '</w:p><w:sectPr><w:pgSz w:w="5760" w:h="4320"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>'
  )});
  const original = input.slice(), previous = Uint8Array.of(91, 92, 93);
  const files = new Map([["/input.docx", input], ["/output/input.pdf", previous]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("taller than the text column"), result.stderr);
  assert.deepEqual([...files], [["/input.docx", original], ["/output/input.pdf", previous]]);
});
