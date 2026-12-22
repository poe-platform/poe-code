import assert from "node:assert/strict";
import { it } from "node:test";
import { docxImageCropEdges } from "./docx-image-crop.js";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const pixels = Uint8Array.from({length: 80 * 40 * 4}, (_, index) => index % 4 === 3 || index % 4 === (Math.floor(index / 4) % 80 < 40 ? 0 : 2) ? 255 : 0);
const png = encodePng({width: 80, height: 40, data: pixels.slice()});
function document(rectangle: string, width = 144, height = 72, fill = '<a:stretch><a:fillRect/></a:stretch>') {
  const drawing = `<w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="${width * 12700}" cy="${height * 12700}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/>${rectangle}${fill}</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:r>${drawing}</w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": png
  });
}

for (const mode of ["command", "libreoffice", "retained", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf:writer_pdf_Export", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode === "libreoffice" ? mode : "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    const memory = mode === "sync" || mode === "async";
    const output = memory ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(memory ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  it(`fills the original frame with the blue half and preserves source bytes (${mode})`, async () => {
    const input = document('<a:srcRect l="50000"/>');
    const entries = readZipArchiveEntries(input);
    assert.ok(new TextDecoder().decode(entries.get("word/document.xml")).includes('<a:srcRect l="50000"/>'));
    assert.deepEqual(entries.get("word/media/image.png"), png);
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0), display = page.evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    assert.equal(image.matrix[0], 288, "enlarge source so its right half fills the 144-point frame");
    assert.equal(Math.abs(image.matrix[3]), 72);
    assert.equal(image.matrix[4], 54 - 144);
    assert.deepEqual(image.clipRect, [54, image.matrix[5], 198, image.matrix[5] + 72], "clip painting to the original display frame");
    const control = await convert(document(""));
    assert.equal(control.exitCode, 0, control.stderr);
    const controlGlyphs = PdfDocument.load(control.output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(display.glyphs.map(glyph => ({clipPaths: glyph.clipPaths, clipRect: glyph.clipRect})), controlGlyphs.map(glyph => ({clipPaths: glyph.clipPaths, clipRect: glyph.clipRect})), "restore control clipping before following text");
    assert.deepEqual(image.decodedRgba, pixels, "PDF keeps original pixels; cropping belongs to placement");
    assert.ok(page.extractText().includes("After"), "image clipping must not leak into following text");
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    let red = 0, blue = 0;
    for (let offset = 0; offset < raster.data.length; offset += 4) {
      if (raster.data[offset] === 255 && raster.data[offset + 1] === 0 && raster.data[offset + 2] === 0) red++;
      if (raster.data[offset] === 0 && raster.data[offset + 1] === 0 && raster.data[offset + 2] === 255) blue++;
    }
    assert.equal(red, 0);
    // Fractional font-derived baselines can leave one antialiased edge row.
    assert.ok(blue >= 144 * 71 && blue <= 145 * 73, `blue pixels: ${blue}`);
  });

  for (const rectangle of ["", "<a:srcRect/>", '<a:srcRect l="0" t="0" r="0" b="0"/>', '<a:srcRect l=" &#48; " t="0" r="0" b="0"/>'])
  for (const [width, height] of [[144, 72], [72, 36]] as const)
  if (mode === "sync" || mode === "command") it(`preserves neutral crop ${rectangle} and ${width}x${height} size (${mode})`, async () => {
    const result = await convert(document(rectangle, width, height));
    assert.equal(result.exitCode, 0, result.stderr);
    const image = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().images[0]!;
    assert.equal(image.matrix[0], width); assert.equal(Math.abs(image.matrix[3]), height);
    assert.equal(image.matrix[4], 54);
    assert.deepEqual(image.decodedRgba, pixels);
  });

  for (const [attributes, width, height, x, bottom] of [
    ['r="50000"', 288, 72, 54, 0], ['t="50000"', 144, 144, 54, 0],
    ['b="50000"', 144, 144, 54, 72], ['l="25000" t="25000" r="25000" b="25000"', 288, 144, -18, 36]
  ] as const) if (mode === "sync" || mode === "command") it(`applies each crop edge ${attributes} (${mode})`, async () => {
    const control = await convert(document("")), result = await convert(document(`<a:srcRect ${attributes}/>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const original = PdfDocument.load(control.output).getPage(0).evaluateDisplayList().images[0]!;
    const image = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().images[0]!;
    assert.equal(image.matrix[0], width); assert.equal(Math.abs(image.matrix[3]), height); assert.equal(image.matrix[4], x);
    // PDF placement uses bottom-up coordinates; bottom crop shifts the source down.
    assert.equal(image.matrix[5], original.matrix[5] - bottom);
    assert.ok(image.clipPaths?.length || image.clipRect);
  });

  for (const edge of ["l", "r", "t", "b"] as const)
  if (mode === "sync" || mode === "command") it(`preserves the white outset on the ${edge} edge (${mode})`, async () => {
    const control = await convert(document(""));
    const result = await convert(document(`<a:srcRect ${edge}="-10000"/>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0), display = page.evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    const original = PdfDocument.load(control.output).getPage(0).evaluateDisplayList().images[0]!;
    const horizontal = edge === "l" || edge === "r";
    const width = horizontal ? 144 / 1.1 : 144, height = horizontal ? 72 : 72 / 1.1;
    assert.ok(Math.abs(image.matrix[0] - width) < 0.001);
    assert.ok(Math.abs(image.matrix[3] - height) < 0.001);
    assert.ok(Math.abs(image.matrix[4] - (54 + (edge === "l" ? 144 - width : 0))) < 0.001);
    assert.ok(Math.abs(image.matrix[5] - (original.matrix[5] + (edge === "b" ? 72 - height : 0))) < 0.001);
    assert.deepEqual(image.clipRect, [54, original.matrix[5], 198, original.matrix[5] + 72]);
    assert.deepEqual(image.decodedRgba, pixels);
    assert.ok(page.extractText().includes("Before") && page.extractText().includes("After"));
    assert.deepEqual(display.glyphs.map(glyph => glyph.bbox), PdfDocument.load(control.output).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.bbox));
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const top = page.height - image.clipRect![3];
    for (const [x, y, color] of [
      [edge === "l" ? 57 : edge === "r" ? 195 : 126, top + (edge === "t" ? 2 : edge === "b" ? 69 : 36), [255, 255, 255]],
      [90, top + 36, [255, 0, 0]], [162, top + 36, [0, 0, 255]]
    ] as const) {
      const offset = (Math.floor(y) * raster.width + x) * 4;
      assert.deepEqual([...raster.data.subarray(offset, offset + 3)], color);
    }
  });

  for (const flip of ['flipH="1"', 'flipV="1"', 'flipH="1" flipV="1"'])
  if (mode === "sync" || mode === "command") it(`composes source cropping with ${flip} (${mode})`, async () => {
    const entries = readZipArchiveEntries(document('<a:srcRect l="50000"/>'));
    entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace("</pic:pic>", `<pic:spPr><a:xfrm ${flip}/></pic:spPr></pic:pic>`)));
    const result = await convert(createStoredZipArchive(Object.fromEntries(entries)));
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0), image = page.evaluateDisplayList().images[0]!;
    assert.equal(image.matrix[0], flip.includes("flipH") ? -288 : 288);
    assert.equal(image.matrix[3], flip.includes("flipV") ? -72 : 72);
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const top = page.height - image.clipRect![3];
    for (const x of [55, 126, 196]) {
      const offset = (Math.floor(top + 36) * raster.width + x) * 4;
      assert.deepEqual([...raster.data.subarray(offset, offset + 3)], flip.includes("flipH") && !flip.includes("flipV") ? [255, 0, 0] : [0, 0, 255]);
    }
  });

  for (const flip of ["", 'flipH="1" flipV="1"'])
  if (mode === "sync" || mode === "command") it(`rotates the cropped frame with ${flip || "no reflection"} (${mode})`, async () => {
    const entries = readZipArchiveEntries(document('<a:srcRect l="50000"/>'));
    entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace("</pic:pic>", `<pic:spPr><a:xfrm rot="5400000" ${flip}/></pic:spPr></pic:pic>`)));
    const result = await convert(createStoredZipArchive(Object.fromEntries(entries)));
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0), image = page.evaluateDisplayList().images[0]!;
    assert.ok(Math.abs(image.matrix[0]) < 0.00001 && Math.abs(image.matrix[3]) < 0.00001);
    assert.ok(Math.abs(Math.abs(image.matrix[1]) - 288) < 0.00001);
    assert.ok(Math.abs(Math.abs(image.matrix[2]) - 72) < 0.00001);
    const rect = image.clipRect!;
    assert.ok(Math.abs(rect[2] - rect[0] - 72) < 0.00001);
    assert.ok(Math.abs(rect[3] - rect[1] - 144) < 0.00001);
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const offset = (Math.floor(page.height - (rect[1] + rect[3]) / 2) * raster.width + Math.floor((rect[0] + rect[2]) / 2)) * 4;
    assert.deepEqual([...raster.data.subarray(offset, offset + 3)], flip.includes("flipH") && !flip.includes("flipV") ? [255, 0, 0] : [0, 0, 255]);
  });

  for (const attributes of ['l="-"', 'l="+"', 'l="--1"', 'l="-1.5"', 'l="-2147483649"', 'l="2147483648"', 'l="-10000" r="110000"', 'l="100000"', 'l="50000" r="50000"', 't="75000" b="25000"', 'l="NaN"', 'l="Infinity"', 'l="1e3"', 'l="0x10"', 'l=""', 'l="1.5"', 'l="50%"', `l="${"9".repeat(65)}"`])
  if (mode !== "libreoffice" || attributes === 'l=""') it(`rejects unsupported crop ${attributes} atomically (${mode})`, async () => {
    const result = await convert(document(`<a:srcRect ${attributes}/>`));
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("DOCX image crop"), result.stderr);
  });

  for (const [rectangle, fill] of [
    ['<a:srcRect l="50000"/><a:srcRect r="10000"/>', '<a:stretch><a:fillRect/></a:stretch>'],
    ['<a:srcRect l="50000"/>', '<a:tile/>'],
    ['<a:srcRect l="50000"/>', '<a:stretch><a:fillRect l="10000"/></a:stretch>']
  ]) if (mode !== "libreoffice") it(`rejects unsupported crop placement ${rectangle} ${fill} (${mode})`, async () => {
    const result = await convert(document(rectangle!, 144, 72, fill));
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("DOCX image crop"), result.stderr);
  });
}

for (const crop of [50000, -10000])
for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves cropped source and existing PDF on ${failure} (${crop})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<a:srcRect l="${crop}"/>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel cropped PDF");
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
    filesystem: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }}, signal: controller.signal,
    limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});

it("accepts signed crop integers and checks the combined visible frame", () => {
  assert.deepEqual(docxImageCropEdges([" -2147483648 ", "+0", "2147483647", "-0"]), [-2147483648, 0, 2147483647, -0]);
  assert.deepEqual(docxImageCropEdges(["-10000", "0", "+25000", "0"]), [-10000, 0, 25000, 0]);
  assert.deepEqual(docxImageCropEdges(["-100001"]), [-100001, 0, 0, 0]);
  assert.throws(() => docxImageCropEdges(["-10000", "0", "110000"]), {message: "Unsupported DOCX image crop: empty source rectangle"});
});
