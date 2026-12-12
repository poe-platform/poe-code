import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import references from "./fixtures/docx-image-fixed-line/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0,
// Fixtures omit unused package parts and styles.
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Exact20's PDF image clips are
// [90, 678.2, 144, 28] and [90, 658.2, 144, 48] (bottom-up x/y/width/height).
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-image-fixed-line/${name}.docx`, import.meta.url)));
const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) <= 0.1, `${label}: ${actual} vs ${expected}`);
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0);
}

for (const route of ["command", "file"] as const) for (const reference of references)
it(`preserves fixed image line geometry and pixels (${reference.name}, ${route})`, async () => {
  const input = fixture(reference.name), parts = readZipArchiveEntries(input);
  const pixels = decodePngImage(parts.get("word/media/image1.png")!).data;
  const page = await convert(input, route), {images, glyphs} = page.evaluateDisplayList();
  assert.equal(images.length, 2);
  for (const [index, image] of images.entries()) {
    const box = reference.images[index]!;
    assert.deepEqual(image.matrix.slice(0, 5), [144, 0, 0, 72, 90]);
    assert.deepEqual(image.decodedRgba, pixels);
    close(page.height - image.matrix[5]! - 72, box[1]!, `image ${index} top`);
    if (index) close(images[0]!.matrix[5]! - image.matrix[5]!, box[1]! - reference.images[0]![1]!, "line pitch");
    if (reference.name === "exact20") {
      assert.ok(image.clipRect, "oversized image must be clipped");
      for (const [axis, expected] of [90, 678.2 - index * 20, 234, 706.2].entries()) close(image.clipRect[axis]!, expected, `clip ${axis}`);
    }
  }
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before imageAfter image");
  assert.ok(glyphs.every(glyph => !glyph.clipRect && !glyph.clipPaths?.length), "restore clipping before following text");
  close(page.height - glyphs[0]!.baselineY, reference.before, "preceding baseline");
  close(page.height - glyphs.find(glyph => glyph.unicode === "A")!.baselineY, reference.after, "following baseline");
  if (reference.name === "exact20") {
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    // Inspect the picture interior above, within, and below its visible area.
    for (const [y, painted] of [[60, false], [90, true], [120, true], [140, false]] as const) {
      const offset = (y * raster.width + 200) * 4;
      assert.equal(raster.data.subarray(offset, offset + 3).some(value => value !== 255), painted, `paint at y=${y}`);
    }
  }
});

for (const count of [1, 2]) for (const exact of [20, 90]) for (const mode of ["direct", "inherited", "override"] as const)
it(`uses ${exact}pt exact spacing for ${count} pictures on one line (${mode})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const spacing = `<w:spacing w:line="${exact * 20}" w:lineRule="exact"/>`;
  const drawing = '<w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r>';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:pPr>${mode === "direct" ? "" : '<w:pStyle w:val="Picture"/>'}${mode === "inherited" ? "" : spacing}</w:pPr>${drawing.repeat(count)}</w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${count === 1 ? 9460 : 12240}" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr>${mode === "override" ? '<w:spacing w:line="480" w:lineRule="auto"/>' : spacing}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Picture"><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image1.png"/></Relationships>'),
    "word/media/image1.png": readZipArchiveEntries(fixture("exact20")).get("word/media/image1.png")!
  });
  const page = await convert(input, "command"), {images, glyphs} = page.evaluateDisplayList();
  assert.equal(images.length, count);
  const pixels = decodePngImage(readZipArchiveEntries(input).get("word/media/image1.png")!).data;
  for (const [index, image] of images.entries()) {
    assert.deepEqual(image.matrix.slice(0, 5), [144, 0, 0, 72, 90 + index * 144]);
    assert.deepEqual(image.decodedRgba, pixels);
    close(page.height - image.matrix[5]! - 72, exact === 20 ? 41.8 : 97.8, "picture top");
    if (exact === 20) {
      assert.ok(image.clipRect);
      close(page.height - image.clipRect[3], 85.8, "paragraph clip top");
    }
  }
  close(page.height - glyphs.find(glyph => glyph.unicode === "A")!.baselineY, exact === 20 ? 139.1 : 209.1, "following baseline");
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`keeps fixed-height source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture("exact20"), previous = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input);
  await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel fixed-height export");
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "--outdir", "/", "/doc.docx"], {
    filesystem: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }}, signal: controller.signal,
    limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
