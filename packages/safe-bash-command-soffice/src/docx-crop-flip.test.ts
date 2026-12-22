import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-crop-flip/${name}.docx`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Fixtures retain the original
// document.xml and image bytes, omitting unrelated styles/metadata. The source is
// red/green above blue/yellow. Writer clips AFTER horizontal reflection:
// left25% retains green:red = 1:2; left10%/right25% retains 8:5.
function checkColors(pdf: PdfDocument, boundary: number, reflected = true) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  assert.equal(image.matrix[0] < 0, reflected);
  const frame = image.clipRect ?? [Math.min(image.matrix[4], image.matrix[4] + image.matrix[0]), image.matrix[5], Math.max(image.matrix[4], image.matrix[4] + image.matrix[0]), image.matrix[5] + image.matrix[3]];
  assert.ok(Math.abs(frame[2]! - frame[0]! - 72) < 0.001, "preserve the 72-point frame width");
  assert.ok(Math.abs(frame[3]! - frame[1]! - 36) < 0.001, "preserve the 36-point frame height");
  const cropX = Math.floor(frame[0]! * 2), cropY = Math.floor((page.height - frame[3]!) * 2);
  const raster = page.renderToBitmap({scale: 2, hideText: true, cropRect: {x: cropX, y: cropY, width: 145, height: 73}});
  // Sample across each half away from the JPEG transition/antialiased edges.
  for (const row of [0.2, 0.8]) for (const column of [0.1, 0.25, 0.42, 0.55, 0.72, 0.9]) {
    const x = Math.floor((frame[0]! + column * 72) * 2) - cropX, y = Math.floor((page.height - frame[3]! + row * 36) * 2) - cropY;
    const offset = (y * raster.width + x) * 4;
    const rightColor = reflected ? column < boundary : column > boundary;
    const expected = row < 0.5 ? (rightColor ? [0, 255, 0] : [255, 0, 0]) : (rightColor ? [255, 255, 0] : [0, 0, 255]);
    for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(raster.data[offset + channel]! - expected[channel]!) < 20,
      `Writer color at ${column},${row}: ${[...raster.data.subarray(offset, offset + 3)]}, expected ${expected}`);
  }
  return image;
}

for (const [name, boundary] of [["left", 1 / 3], ["mixed", 8 / 13], ["mixed-jpeg", 8 / 13]] as const)
it(`matches Writer crop/reflection order for ${name} and retains source image payload`, async () => {
  const input = fixture(name), pdf = await convert(input);
  const image = checkColors(pdf, boundary);
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(glyph => !glyph.clipPaths?.length && !glyph.clipRect), "restore clipping before text");
  const entries = readZipArchiveEntries(input);
  const media = [...entries].find(([path]) => path.startsWith("word/media/"))![1];
  assert.deepEqual([image.width, image.height], [80, 40]);
  if (name === "mixed-jpeg") {
    const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
      if (value.kind !== "stream") return false;
      const filter = dictGet(value.dict, "Filter");
      return filter?.kind === "name" && filter.decoded === "DCTDecode";
    });
    assert.ok(stream?.kind === "stream");
    assert.deepEqual(stream.rawBytes, media, "retain original JPEG bytes");
  } else assert.deepEqual(image.decodedRgba, decodePngImage(media).data, "retain original PNG pixels");
  assert.ok(pdf.extractText().includes("Before"));
  assert.ok(pdf.extractText().includes("After"));
});

for (const mode of ["plain", "crop", "flip"] as const)
it(`keeps the ${mode}-only control unchanged`, async () => {
  const entries = readZipArchiveEntries(fixture("left"));
  let xml = decode(entries.get("word/document.xml"));
  if (mode !== "crop") xml = xml.replace('<a:srcRect l="25000"/>', "");
  if (mode !== "flip") xml = xml.replace('flipH="1"', 'flipH="0"');
  entries.set("word/document.xml", encode(xml));
  checkColors(await convert(createStoredZipArchive(Object.fromEntries(entries))), mode === "crop" ? 1 / 3 : 0.5, mode === "flip");
});

for (const location of ["inline", "table"] as const)
it(`uses Writer crop/reflection order in ${location} content`, async () => {
  const source = readZipArchiveEntries(fixture("left")), xml = decode(source.get("word/document.xml"));
  const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
  const paragraph = `<w:p><w:r><w:t>Before</w:t>${drawing}<w:t>After</w:t></w:r></w:p>`;
  const namespaces = xml.slice(xml.indexOf("<w:document") + "<w:document".length, xml.indexOf(">", xml.indexOf("<w:document")));
  const entries: Record<string, Uint8Array> = {"word/media/image1.png": source.get("word/media/image1.png")!};
  let body = paragraph;
  if (location === "table") body = `<w:tbl><w:tblGrid><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>`;
  entries["word/_rels/document.xml.rels"] = source.get("word/_rels/document.xml.rels")!;
  entries["word/document.xml"] = encode(`<w:document${namespaces}><w:body>${body}</w:body></w:document>`);
  checkColors(await convert(createStoredZipArchive(entries)), 1 / 3);
});

// Samples recorded from the same LibreOffice WASM build above, inside its
// 72x36-point frame. Both reflections preserve the source crop edges; the
// horizontal-only Writer path exchanges them. W records negative crop margins.
const columns = [0.04, 0.12, 0.25, 0.35, 0.44, 0.55, 0.65, 0.78, 0.90, 0.97];
const rows = [0.04, 0.12, 0.25, 0.45, 0.60, 0.75, 0.88, 0.97];
const colors: Record<string, readonly number[]> = {R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], Y: [255, 255, 0], W: [255, 255, 255]};
for (const [name, crop, flip, samples] of [
  ["mixed-h", "l=\"10000\" r=\"25000\" t=\"10000\" b=\"20000\"", "h", "GGGGGGRRRR GGGGGGRRRR GGGGGGRRRR GGGGGGRRRR YYYYYYBBBB YYYYYYBBBB YYYYYYBBBB YYYYYYBBBB"],
  ["mixed-hv", "l=\"10000\" r=\"25000\" t=\"10000\" b=\"20000\"", "hv", "YYYYBBBBBB YYYYBBBBBB YYYYBBBBBB GGGGRRRRRR GGGGRRRRRR GGGGRRRRRR GGGGRRRRRR GGGGRRRRRR"],
  ["mixed-none", "l=\"10000\" r=\"25000\" t=\"10000\" b=\"20000\"", "none", "RRRRRRGGGG RRRRRRGGGG RRRRRRGGGG RRRRRRGGGG BBBBBBYYYY BBBBBBYYYY BBBBBBYYYY BBBBBBYYYY"],
  ["mixed-v", "l=\"10000\" r=\"25000\" t=\"10000\" b=\"20000\"", "v", "BBBBBBYYYY BBBBBBYYYY BBBBBBYYYY RRRRRRGGGG RRRRRRGGGG RRRRRRGGGG RRRRRRGGGG RRRRRRGGGG"],
  ["outset-h", "l=\"-10000\" r=\"-20000\" t=\"-10000\" b=\"-20000\"", "h", "WWWWWWWWWW WGGGGRRRWW WGGGGRRRWW WGGGGRRRWW WYYYYBBBWW WYYYYBBBWW WWWWWWWWWW WWWWWWWWWW"],
  ["outset-hv", "l=\"-10000\" r=\"-20000\" t=\"-10000\" b=\"-20000\"", "hv", "WWWWWWWWWW WWWWWWWWWW WWYYYBBBBW WWYYYBBBBW WWGGGRRRRW WWGGGRRRRW WWGGGRRRRW WWWWWWWWWW"],
  ["outset-none", "l=\"-10000\" r=\"-20000\" t=\"-10000\" b=\"-20000\"", "none", "WWWWWWWWWW WRRRRGGGWW WRRRRGGGWW WRRRRGGGWW WBBBBYYYWW WBBBBYYYWW WWWWWWWWWW WWWWWWWWWW"],
  ["outset-v", "l=\"-10000\" r=\"-20000\" t=\"-10000\" b=\"-20000\"", "v", "WWWWWWWWWW WWWWWWWWWW WBBBBYYYWW WBBBBYYYWW WRRRRGGGWW WRRRRGGGWW WRRRRGGGWW WWWWWWWWWW"],
  ["left-hv", "l=\"25000\"", "hv", "YYYYYYYBBB YYYYYYYBBB YYYYYYYBBB YYYYYYYBBB GGGGGGGRRR GGGGGGGRRR GGGGGGGRRR GGGGGGGRRR"],
  ["left-none", "l=\"25000\"", "none", "RRRGGGGGGG RRRGGGGGGG RRRGGGGGGG RRRGGGGGGG BBBYYYYYYY BBBYYYYYYY BBBYYYYYYY BBBYYYYYYY"],
  ["plain-hv", "", "hv", "YYYYYBBBBB YYYYYBBBBB YYYYYBBBBB YYYYYBBBBB GGGGGRRRRR GGGGGRRRRR GGGGGRRRRR GGGGGRRRRR"],
  ["plain-none", "", "none", "RRRRRGGGGG RRRRRGGGGG RRRRRGGGGG RRRRRGGGGG BBBBBYYYYY BBBBBYYYYY BBBBBYYYYY BBBBBYYYYY"],
  ["top-hv", "t=\"25000\"", "hv", "YYYYYBBBBB YYYYYBBBBB YYYYYBBBBB YYYYYBBBBB YYYYYBBBBB GGGGGRRRRR GGGGGRRRRR GGGGGRRRRR"],
  ["top-none", "t=\"25000\"", "none", "RRRRRGGGGG RRRRRGGGGG RRRRRGGGGG BBBBBYYYYY BBBBBYYYYY BBBBBYYYYY BBBBBYYYYY BBBBBYYYYY"]
] as const) it(`matches recorded Writer color placement for ${name}`, async () => {
  const entries = readZipArchiveEntries(fixture("left"));
  entries.set("word/document.xml", encode(decode(entries.get("word/document.xml"))
    .replace('<a:srcRect l="25000"/>', `<a:srcRect ${crop}/>`)
    .replace('flipH="1"', `flipH="${flip.includes("h") ? 1 : 0}" flipV="${flip.includes("v") ? 1 : 0}"`)));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  assert.equal(image.matrix[0] < 0, flip.includes("h"));
  assert.equal(image.matrix[3] < 0, flip.includes("v"));
  assert.deepEqual(image.decodedRgba, decodePngImage(entries.get("word/media/image1.png")!).data, "retain original pixels");
  const frame = image.clipRect ?? [
    Math.min(image.matrix[4], image.matrix[4] + image.matrix[0]), Math.min(image.matrix[5], image.matrix[5] + image.matrix[3]),
    Math.max(image.matrix[4], image.matrix[4] + image.matrix[0]), Math.max(image.matrix[5], image.matrix[5] + image.matrix[3])
  ];
  assert.ok(Math.abs(frame[2]! - frame[0]! - 72) < 0.001, "preserve frame width");
  assert.ok(Math.abs(frame[3]! - frame[1]! - 36) < 0.001, "preserve frame height");
  const left = frame[0]!, top = page.height - frame[3]!, x = Math.floor(left * 4), y = Math.floor(top * 4);
  const raster = page.renderToBitmap({scale: 4, hideText: true, cropRect: {x, y, width: 289, height: 145}});
  const expectedRows = samples.split(" ");
  for (const [rowIndex, row] of rows.entries()) for (const [columnIndex, column] of columns.entries()) {
    const offset = ((Math.floor((top + row * 36) * 4) - y) * raster.width + Math.floor((left + column * 72) * 4) - x) * 4;
    const expected = colors[expectedRows[rowIndex]![columnIndex]!]!;
    for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(raster.data[offset + channel]! - expected[channel]!) < 25,
      `${name} at ${column},${row}: ${[...raster.data.subarray(offset, offset + 3)]}, expected ${expected}`);
  }
  assert.ok(display.glyphs.every(glyph => !glyph.clipPaths?.length && !glyph.clipRect), "restore clipping before text");
  assert.ok(pdf.extractText().includes("Before") && pdf.extractText().includes("After"));
});
