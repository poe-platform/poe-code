import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const green = '<w:shd w:val="clear" w:fill="00FF00" w:color="auto"/>';
const paragraph = (text: string, properties = "", size = 11) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:sz w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
function document(body: string, pageHeight = 15840) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="${pageHeight}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
}
const greenPaths = (page: ReturnType<PdfDocument["getPage"]>) => page.evaluateDisplayList().paths.filter(path => path.fillColor?.r === 0 && path.fillColor.g === 1 && path.fillColor.b === 0);

for (const mode of ["sync", "async", "command"] as const) {
  async function convert(input: Uint8Array) {
    const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf:writer_pdf_Export", "/doc.docx"];
    let stderr = "";
    try {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
      assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
      if (result.exitCode) assert.deepEqual(output, previous);
      return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
    } finally { await fs.destroy(); }
  }

  for (const shading of [green, '<w:shd w:val="solid" w:color="00FF00" w:fill="FF0000"/>'])
  it(`paints only the paragraph area behind sized text (${mode}, ${shading})`, async () => {
    const body = (fill: string) => paragraph("AbCdEf", '<w:spacing w:before="0" w:after="120"/>' + fill, 20) + paragraph("After paragraph", '<w:spacing w:before="120" w:after="0"/>');
    const control = await convert(document(body(""))), actual = await convert(document(body(shading)));
    assert.equal(control.exitCode, 0, control.stderr); assert.equal(actual.exitCode, 0, actual.stderr); assert.equal(actual.stderr, "");
    const baseline = PdfDocument.load(control.output).getPage(0).evaluateDisplayList();
    const page = PdfDocument.load(actual.output).getPage(0), display = page.evaluateDisplayList();
    assert.deepEqual(display.glyphs, baseline.glyphs, "shading preserves text, font sizes, colors and coordinates");
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AbCdEfAfter paragraph");
    assert.ok(display.glyphs.slice(0, 6).every(glyph => glyph.fontSize === 20));
    assert.ok(display.glyphs.slice(6).every(glyph => glyph.fontSize === 11));
    // LibreOffice 24.2.7.2 / PDFium: green x72..540, top72..96;
    // first A ink x72.26, y701.45..716.03, 20pt. Allow the existing
    // Helvetica line-metric difference, without moving text to fake a match.
    const fill = greenPaths(page);
    assert.equal(fill.length, 1);
    const rect = fill[0]!.segments[0]!;
    assert.equal(rect.kind, "rect");
    if (rect.kind !== "rect") return;
    assert.equal(rect.x, 72); assert.equal(rect.width, 468);
    assert.equal(rect.y + rect.height, 720);
    assert.ok(Math.abs(rect.height - 24) < 3);
    assert.equal(display.glyphs[0]!.matrix[4], 72.1);
    assert.ok(Math.abs(display.glyphs[0]!.baselineY - 701.45) < 3);
    const paint = display.operations!.findIndex(op => op.kind === "path" && op.value.fillColor?.g === 1 && op.value.fillColor.r === 0);
    assert.ok(display.operations!.slice(paint + 1).some(op => op.kind === "glyph" && op.value.unicode === "A"));
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const pixel = (x: number, y: number) => Array.from(raster.data.subarray((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3));
    assert.deepEqual(pixel(300, 80), [0, 255, 0]);
    for (const [x, y] of [[71, 80], [540, 80], [300, 71], [300, 100], [300, 115]]) assert.deepEqual(pixel(x!, y!), [255, 255, 255]);
  });

  for (const shading of ["", '<w:shd w:val="nil" w:fill="00FF00"/>', '<w:shd w:val="clear" w:fill="auto"/>', '<w:shd w:val="solid" w:color="auto" w:fill="00FF00"/>', '<w:shd/>'])
  it(`leaves absent or disabled paragraph shading unpainted (${mode}, ${shading})`, async () => {
    const control = await convert(document(paragraph("Target"))), actual = await convert(document(paragraph("Target", shading)));
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.deepEqual(PdfDocument.load(actual.output).getPage(0).evaluateDisplayList(), PdfDocument.load(control.output).getPage(0).evaluateDisplayList());
  });

  it(`clips multiline shading to the indented paragraph on each page (${mode})`, async () => {
    const body = (fill: string) => paragraph(Array(18).fill("Wrapped line</w:t><w:br/><w:t>").join("") + "Last line", fill + '<w:ind w:left="720" w:firstLine="360"/>') + paragraph("After");
    const control = await convert(document(body(""), 4800)), actual = await convert(document(body(green), 4800));
    assert.equal(actual.exitCode, 0, actual.stderr);
    const pdf = PdfDocument.load(actual.output), baseline = PdfDocument.load(control.output);
    assert.ok(pdf.pageCount > 1); assert.equal(pdf.pageCount, baseline.pageCount);
    let lines = 0;
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), display = page.evaluateDisplayList();
      assert.deepEqual(display.glyphs, baseline.getPage(index).evaluateDisplayList().glyphs);
      for (const fill of greenPaths(page)) {
        const rect = fill.segments[0]!; assert.equal(rect.kind, "rect");
        if (rect.kind !== "rect") continue;
        assert.equal(rect.x, 108); assert.equal(rect.width, 432);
        assert.ok(rect.y >= 72 && rect.y + rect.height <= page.height - 72 + 0.001);
        const glyphs = display.glyphs.filter(glyph => glyph.baselineY >= rect.y && glyph.baselineY < rect.y + rect.height);
        assert.ok(glyphs.length); assert.ok(!glyphs.map(glyph => glyph.unicode).join("").includes("After"));
        lines++;
      }
    }
    assert.equal(lines, 19);
  });

  it(`covers automatic wrapping without painting the following paragraph (${mode})`, async () => {
    const actual = await convert(document(paragraph("Wrapped words ".repeat(30), green) + paragraph("After")));
    assert.equal(actual.exitCode, 0, actual.stderr);
    const page = PdfDocument.load(actual.output).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.ok(baselines.length > 3);
    assert.equal(greenPaths(page).length, baselines.length - 1);
    for (const fill of greenPaths(page)) {
      const rect = fill.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind === "rect") assert.ok(rect.y > baselines.at(-1)!);
    }
  });

  for (const fill of ["000000", "1234ab"])
  it(`preserves paragraph RGB ${fill} without interpreting it as no-fill (${mode})`, async () => {
    const actual = await convert(document(paragraph("Target", `<w:shd w:fill="${fill}"/>`)));
    assert.equal(actual.exitCode, 0, actual.stderr);
    const paths = PdfDocument.load(actual.output).getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, 1);
    for (const [index, channel] of (["r", "g", "b"] as const).entries())
      assert.ok(Math.abs(paths[0]!.fillColor![channel] - Number.parseInt(fill.slice(index * 2, index * 2 + 2), 16) / 255) < 0.00001);
  });

  it(`shades an empty paragraph without leaking into its neighbor (${mode})`, async () => {
    const actual = await convert(document(paragraph("", green) + paragraph("After")));
    assert.equal(actual.exitCode, 0, actual.stderr);
    const page = PdfDocument.load(actual.output).getPage(0);
    assert.equal(greenPaths(page).length, 1);
    assert.equal(page.extractText().trim(), "After");
  });

  for (const shading of ['<w:shd w:fill="invalid"/>', '<w:shd w:themeFill="accent1"/>', '<w:shd w:val="pct50" w:fill="00FF00"/>', `<w:shd w:fill="${"0".repeat(65)}"/>`])
  it(`rejects unsupported paragraph shading atomically (${mode}, ${shading})`, async () => {
    const result = await convert(document(paragraph("Target", shading)));
    assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("DOCX paragraph shading"), result.stderr);
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves shaded source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(paragraph("Target", green)), previous = encode("previous PDF"), reason = new Error("cancel shaded paragraph");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  try {
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});
