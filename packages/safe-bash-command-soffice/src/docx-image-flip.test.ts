import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const pixels = new Uint8Array(80 * 40 * 4);
for (let y = 0; y < 40; y++) for (let x = 0; x < 80; x++) pixels.set(x < 40 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 80 + x) * 4);
const media = encodePng({width: 80, height: 40, data: pixels});
function document(transform: string, width = 144) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:pic="pic" xmlns:r="r"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="${width * 12700}" cy="${width * 6350}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill><pic:spPr>${transform}</pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": media
  });
}
const modes = ["sync", "async", "retained", "command", "libreoffice"] as const;
async function convert(mode: typeof modes[number], input: Uint8Array) {
  const previous = Uint8Array.of(1, 2, 3), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf:writer_pdf_Export", "--outdir", "/", "/doc.docx"];
  let stderr = "";
  const sink = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "retained"
    ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: sink})
    : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode === "libreoffice" ? "libreoffice" : "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: sink});
  assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output: mode === "sync" || mode === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"), previous};
}

for (const mode of modes)
for (const [attributes, horizontal, vertical, width] of [
  [undefined, false, false, 144], ["", false, false, 72],
  ['flipH="1"', true, false, 144], ['flipH="true"', true, false, 72],
  ['flipH="0"', false, false, 144], ['flipH="false"', false, false, 144],
  ['flipH=" &#49; " flipV="false"', true, false, 144],
  ['flipH="1" flipV="1"', true, true, 144], ['flipV="true"', false, true, 144]
] as const) if (mode === "sync" || mode === "command" || attributes === 'flipH="1"') it(`preserves DOCX image reflection (${mode}, ${attributes}, ${width})`, async () => {
  const transform = attributes === undefined ? "" : `<a:xfrm ${attributes}><a:off x="0" y="0"/><a:ext cx="${width * 12700}" cy="${width * 6350}"/></a:xfrm>`;
  const input = document(transform, width), entries = readZipArchiveEntries(input);
  assert.ok(new TextDecoder().decode(entries.get("word/document.xml")).includes(transform));
  assert.deepEqual(entries.get("word/media/image.png"), media);
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(result.output).getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.images.length, 1);
  const matrix = display.images[0]!.matrix;
  assert.equal(matrix[0], horizontal ? -width : width);
  assert.equal(matrix[3], vertical ? -width / 2 : width / 2);
  assert.equal(Math.min(matrix[4], matrix[4] + matrix[0]), 54);
  assert.equal(Math.max(matrix[4], matrix[4] + matrix[0]), 54 + width);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  if (attributes === 'flipH="1"' || attributes === undefined || width === 72) {
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const top = page.height - Math.max(matrix[5], matrix[5] + matrix[3]);
    const sample = (x: number) => [...raster.data.subarray((Math.floor(top + width / 4) * raster.width + x) * 4, (Math.floor(top + width / 4) * raster.width + x) * 4 + 3)];
    assert.deepEqual(sample(54 + width / 4), horizontal ? [0, 0, 255] : [255, 0, 0]);
    assert.deepEqual(sample(54 + width * 3 / 4), horizontal ? [255, 0, 0] : [0, 0, 255]);
  }
});

for (const mode of modes)
for (const transform of ['<a:xfrm flipH="yes"/>', '<a:xfrm flipH=""/>', '<a:xfrm flipV="2"/>', `<a:xfrm flipH="${"1".repeat(100)}"/>`, '<a:xfrm flipH="1"/><a:xfrm flipH="0"/>'])
if (mode !== "libreoffice" || transform === '<a:xfrm flipH="yes"/>') it(`rejects unsupported DOCX reflection atomically (${mode}, ${transform.slice(0, 40)})`, async () => {
  const result = await convert(mode, document(transform));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Unsupported DOCX (image reflection|image rotation)/);
  assert.deepEqual(result.output, result.previous);
});

for (const mode of ["cancel", "budget"] as const) it(`keeps reflected DOCX conversion atomic on ${mode}`, async () => {
  const input = document('<a:xfrm flipH="1"/>'), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(failure); return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});

for (const mode of modes) if (mode === "sync" || mode === "command") it(`combines DOCX reflection with clockwise rotation (${mode})`, async () => {
  const control = await convert(mode, document(""));
  const result = await convert(mode, document('<a:xfrm rot="5400000" flipH="1"/>'));
  assert.equal(result.exitCode, 0, result.stderr);
  const baseline = PdfDocument.load(control.output).getPage(0).evaluateDisplayList().images[0]!.matrix;
  const matrix = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().images[0]!.matrix;
  for (const [index, expected] of [0, 144, 72, 0].entries()) assert.ok(Math.abs(matrix[index]! - expected) < 0.00001);
  assert.ok(Math.abs(matrix[4] - baseline[4]) < 0.00001, "rotated bounds start at the inline slot");
  assert.ok(Math.abs(matrix[5] + 144 - (baseline[5] + 72)) < 0.00001, "rotated bounds keep the line top");
});
