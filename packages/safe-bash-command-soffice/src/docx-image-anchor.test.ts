import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readZipArchiveEntries, createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const pixels = new Uint8Array(80 * 40 * 4);
for (let y = 0; y < 40; y++) for (let x = 0; x < 80; x++) pixels.set(x < 40 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * 80 + x) * 4);
const media = encodePng({width: 80, height: 40, data: pixels});
function anchor(x: number, y: number) {
  return `<wp:anchor simplePos="0" behindDoc="0"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${x * 12700}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${y * 12700}</wp:posOffset></wp:positionV><wp:wrapNone/>`;
}
function document(position = "<wp:inline>", width = 144, pageBreak = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w" xmlns:wp="wp" xmlns:wp14="wp14" xmlns:a="a" xmlns:pic="pic" xmlns:r="r"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p>${pageBreak}<w:p><w:r><w:drawing>${position}<wp:extent cx="${width * 12700}" cy="914400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>${position.startsWith("<wp:anchor") ? "</wp:anchor>" : "</wp:inline>"}</w:drawing></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": media
  });
}
const modes = ["sync", "async", "retained", "command", "libreoffice"] as const;
async function convert(mode: typeof modes[number], input: Uint8Array) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf:writer_pdf_Export", "--outdir", "/", "/doc.docx"];
  let stderr = "";
  const sink = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "retained"
    ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: sink})
    : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode === "libreoffice" ? "libreoffice" : "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: sink});
  assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output: mode === "sync" || mode === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"), previous};
}

for (const mode of modes) it(`places floating pictures at page offsets while preserving their paragraph line (${mode})`, async () => {
  let afterY: number | undefined;
  for (const [x, y] of [[288, 216], [72, 144], [0, 0]]) {
    const result = await convert(mode, document(anchor(x!, y!)));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix, [144, 0, 0, 72, x, page.height - y! - 72]);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
    const baseline = display.glyphs.find(glyph => glyph.unicode === "A")!.baselineY;
    if (afterY !== undefined) assert.equal(baseline, afterY);
    afterY = baseline;
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const bounds = [Infinity, Infinity, -1, -1];
    for (let row = 0; row < raster.height; row++) for (let col = 0; col < raster.width; col++) {
      const at = (row * raster.width + col) * 4;
      if (raster.data[at + 1] === 0 && (raster.data[at] === 255 || raster.data[at + 2] === 255)) {
        bounds[0] = Math.min(bounds[0]!, col); bounds[1] = Math.min(bounds[1]!, row);
        bounds[2] = Math.max(bounds[2]!, col); bounds[3] = Math.max(bounds[3]!, row);
      }
    }
    assert.deepEqual(bounds, [x, y, x! + 144, y! + 72]);
    const sample = (col: number) => [...raster.data.subarray(((y! + 36) * raster.width + col) * 4, ((y! + 36) * raster.width + col) * 4 + 3)];
    assert.deepEqual(sample(x! + 36), [255, 0, 0]);
    assert.deepEqual(sample(x! + 108), [0, 0, 255]);
  }
  const inline = await convert(mode, document());
  assert.equal(inline.exitCode, 0, inline.stderr);
  const display = PdfDocument.load(inline.output).getPage(0).evaluateDisplayList();
  assert.deepEqual(display.images[0]!.matrix.slice(0, 5), [144, 0, 0, 72, 81.05]);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  const entries = readZipArchiveEntries(document(anchor(288, 216)));
  const xml = new TextDecoder().decode(entries.get("word/document.xml"));
  entries.set("word/document.xml", encode(xml.slice(0, xml.indexOf("<w:drawing>")) + xml.slice(xml.indexOf("</w:drawing>") + "</w:drawing>".length)));
  const blank = await convert(mode, createStoredZipArchive(Object.fromEntries(entries)));
  assert.equal(blank.exitCode, 0, blank.stderr);
  assert.equal(afterY, PdfDocument.load(blank.output).getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "A")!.baselineY);
});

for (const mode of modes) it(`preserves page-relative size, fractional offsets and the anchor page (${mode})`, async () => {
  const result = await convert(mode, document(anchor(-1.5, 720.25), 540, '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'));
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0);
  const page = pdf.getPage(1);
  assert.deepEqual(page.evaluateDisplayList().images[0]!.matrix, [540, 0, 0, 72, -1.5, page.height - 720.25 - 72]);
});

const supported = anchor(288, 216);
for (const mode of modes) it(`diagnoses unsupported floating picture forms atomically (${mode})`, async () => {
  for (const position of [
    supported.replace('relativeFrom="page"', 'relativeFrom="column"'),
    supported.replace("<wp:posOffset>3657600</wp:posOffset>", "<wp:align>center</wp:align>"),
    supported.replace('<wp:wrapNone/>', '<wp:wrapTight><wp:wrapPolygon/></wp:wrapTight>'),
    supported.replace('<wp:wrapNone/>', '<wp:wrapSquare/>'),
    supported.replace('relativeFrom="page"><wp:posOffset>2743200', 'relativeFrom="line"><wp:posOffset>2743200'),
    supported.replace('<wp:posOffset>3657600</wp:posOffset>', '<wp:posOffset><wp:align>3657600</wp:align></wp:posOffset>'),
    supported.replace('<wp:wrapNone/>', ''),
    supported.replace('simplePos="0"', 'simplePos="1"'),
    supported.replace('behindDoc="0"', 'behindDoc="invalid"'),
    supported.replace('behindDoc="0"', 'behindDoc="2"'),
    supported.replace(' behindDoc="0"', ''),
    supported.replace('3657600', 'NaN'),
    supported.replace('3657600', '1.5'),
    supported.replace('3657600', '2147483648'),
    supported.replace('3657600', '1'.repeat(100)),
    supported.replace('<wp:wrapNone/>', '<wp:wrapNone/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>'),
    supported.replace('<wp:wrapNone/>', '<wp:wrapNone/><wp14:sizeRelH relativeFrom="page"><wp14:pctWidth>50000</wp14:pctWidth></wp14:sizeRelH>')
  ]) {
    const result = await convert(mode, document(position));
    assert.equal(result.exitCode, 1, position);
    assert.match(result.stderr, /Unsupported DOCX floating picture/);
    assert.deepEqual(result.output, result.previous);
  }
});

for (const mode of ["cancel", "budget"] as const) it(`keeps floating picture conversion atomic on ${mode}`, async () => {
  const input = document(supported), previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled");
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

for (const mode of modes) it(`rejects background pictures explicitly in PDF export (${mode})`, async () => {
  for (const behindDoc of ["1", "true"]) {
    const result = await convert(mode, document(supported.replace('behindDoc="0"', `behindDoc="${behindDoc}"`)));
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Unsupported DOCX floating picture: behind-text PDF export/);
    assert.deepEqual(result.output, result.previous);
  }
});

for (const mode of modes) it(`rejects margin-relative pictures explicitly in PDF export (${mode})`, async () => {
  const result = await convert(mode, document(supported.replace('relativeFrom="page"', 'relativeFrom="margin"')));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Unsupported DOCX floating picture: margin-relative PDF export/);
  assert.deepEqual(result.output, result.previous);
});

for (const mode of modes) it(`rejects paragraph-relative pictures explicitly in PDF export (${mode})`, async () => {
  const result = await convert(mode, document(supported.replace('<wp:positionV relativeFrom="page">', '<wp:positionV relativeFrom="paragraph">')));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Unsupported DOCX floating picture: paragraph-relative PDF export/);
  assert.deepEqual(result.output, result.previous);
});
