import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { decodePngImage } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(width: number, height: number, placedWidth: number, placedHeight: number, table = false) {
  const drawing = `<w:drawing><wp:inline><wp:extent cx="${placedWidth * 12700}" cy="${placedHeight * 12700}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
  const picture = `<w:p><w:r>${drawing}</w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p>${table ? `<w:tbl><w:tblGrid><w:gridCol w:w="528"/></w:tblGrid><w:tr><w:tc>${picture}</w:tc></w:tr></w:tbl>` : picture}<w:p><w:r><w:t>After image</w:t></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": encodePng({width, height, data: Uint8Array.from({length: width * height * 4}, (_, i) => i % 4 === 3 ? 128 : (i * 17 + Math.floor(i / (width * 4)) * 31) % 256)})
  });
}

// Recorded LibreOffice WASM 24.8.8: a 200px image placed at 72pt stays
// unchanged at 50 DPI, but reduces to 51px at 51 DPI.
for (const typed of [false, true]) for (const [resolution, reduce, expected] of [
  [1, true, 200], [49, true, 200], [50, true, 200], [51, true, 51],
  [150, true, 150], [300, true, 200], [50, false, 200], [51, false, 200]
] as const) it(`activates image reduction only above 50 DPI (${resolution}, reduce=${reduce}, typed=${typed})`, async () => {
  const input = document(200, 200, 72, 72), fs = createMemoryFuseFileSystem();
  const options = typed ? {
    UseLosslessCompression: {type: "boolean", value: "true"},
    ReduceImageResolution: {type: "boolean", value: String(reduce)},
    MaxImageResolution: {type: "long", value: String(resolution)}
  } : {UseLosslessCompression: true, ReduceImageResolution: reduce, MaxImageResolution: resolution};
  await writeFuseFile(fs, "/input.docx", input);
  try {
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const images = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, 1);
    const image = images[0]!;
    assert.deepEqual([image.width, image.height], [expected, expected]);
    assert.deepEqual([image.matrix[0], image.matrix[3]], [72, 72]);
    if (expected === 200) {
      const source = decodePngImage(readZipArchiveEntries(input).get("word/media/image.png")!);
      assert.deepEqual(image.decodedRgba, source.data, "retain every source color and alpha sample");
    }
  } finally {await fs.destroy();}
});

it("reduces a 300-DPI image to 150 DPI without changing placement, text or input", async () => {
  // Recorded LibreOffice WASM 24.8.8 output: 300x150 when enabled, 600x300
  // when disabled; both retain a 144x72-point picture and surrounding text.
  const input = document(600, 300, 144, 72);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const displays = [];
  try {
    for (const reduce of [false, true]) {
      const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: "true"}, ReduceImageResolution: {type: "boolean", value: String(reduce)}, MaxImageResolution: {type: "long", value: "150"}});
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      assert.ok(pdf.extractText().includes("Before image"));
      assert.ok(pdf.extractText().includes("After image"));
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      assert.deepEqual([image.width, image.height], reduce ? [300, 150] : [600, 300]);
      assert.deepEqual([Math.abs(image.matrix[0]), Math.abs(image.matrix[3])], [144, 72]);
      displays.push(display);
    }
    assert.deepEqual(displays[1]!.images[0]!.matrix, displays[0]!.images[0]!.matrix);
    assert.deepEqual(displays[1]!.glyphs, displays[0]!.glyphs);
  } finally {await fs.destroy();}
});

for (const [options, expected] of [
  [{ReduceImageResolution: true, MaxImageResolution: 150}, [30, 15]],
  [{ReduceImageResolution: false, MaxImageResolution: 150}, [120, 60]],
  [{MaxImageResolution: 150}, [120, 60]],
  [{ReduceImageResolution: true, MaxImageResolution: 600}, [120, 60]],
  [{ReduceImageResolution: true, MaxImageResolution: 0}, [120, 60]],
  [{ReduceImageResolution: true, MaxImageResolution: "invalid"}, [120, 60]]
] as const) it(`honors direct PDF resolution options without upscaling: ${JSON.stringify(options)}`, async () => {
  const {runSofficeFileCli} = await import("./index.js");
  const input = document(120, 60, 14.4, 7.2), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  try {
    const result = await runSofficeFileCli(["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const image = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().images[0]!;
    assert.deepEqual([image.width, image.height], expected);
    assert.deepEqual([image.matrix[0], image.matrix[3]], [14.4, 7.2]);
    assert.ok(image.decodedRgba);
    for (let i = 3; i < image.decodedRgba.length; i += 4) assert.equal(image.decodedRgba[i], 128, "PDF soft mask retains alpha");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

it("bases table-image resolution on its scaled placement inside the cell", async () => {
  const {runSofficeFileCli} = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", document(120, 60, 144, 72, true));
  try {
    const result = await runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"ReduceImageResolution":true,"MaxImageResolution":150}', "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const display = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
    const image = display.images[0]!;
    assert.deepEqual([image.width, image.height], [30, 15]);
    assert.deepEqual([image.matrix[0], image.matrix[3]], [14.4, 7.2]);
  } finally {await fs.destroy();}
});

it("keeps separate resolutions for the same header image placed at different sizes", async () => {
  const {readZipArchiveEntries, runSofficeFileCli} = await import("./index.js");
  const entries = readZipArchiveEntries(document(120, 60, 144, 72));
  const xml = new TextDecoder().decode(entries.get("word/document.xml"));
  const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
  const namespaceEnd = xml.indexOf("><w:body>");
  const namespaces = xml.slice("<w:document".length, namespaceEnd);
  entries.set("word/document.xml", encode(xml.replace("</w:body>", '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr></w:body>')));
  const relationships = new TextDecoder().decode(entries.get("word/_rels/document.xml.rels"));
  entries.set("word/_rels/document.xml.rels", encode(relationships.replace("</Relationships>", '<Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.xml"/></Relationships>')));
  entries.set("word/header.xml", encode(`<w:hdr${namespaces}><w:p><w:r>${drawing.replace('cx="1828800" cy="914400"', 'cx="182880" cy="91440"')}${drawing.replace('cx="1828800" cy="914400"', 'cx="365760" cy="182880"')}</w:r></w:p></w:hdr>`));
  entries.set("word/_rels/header.xml.rels", encode('<Relationships><Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image.png"/></Relationships>'));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", createStoredZipArchive(Object.fromEntries(entries)));
  try {
    const result = await runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"ReduceImageResolution":true,"MaxImageResolution":150}', "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const images = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().images;
    assert.deepEqual(images.map(image => [image.matrix[0], image.width, image.height]).sort((a, b) => a[0]! - b[0]!), [[14.4, 30, 15], [28.8, 60, 30], [144, 120, 60]]);
  } finally {await fs.destroy();}
});

// Recorded LibreOffice WASM 24.8.8 lossless output at 100 DPI: either 50px
// dimension exempts the image; crossing to 51px permits proportional reduction.
for (const [width, height, placedWidth, placedHeight, expected] of [
  [49, 100, 18, 36, [49, 100]],
  [50, 100, 18, 36, [50, 100]],
  [51, 100, 18, 36, [25, 49]],
  [100, 49, 36, 18, [100, 49]],
  [100, 50, 36, 18, [100, 50]],
  [100, 51, 36, 18, [49, 25]]
] as const) it(`preserves small image pixels at the ${width}x${height} resolution boundary`, async () => {
  const input = document(width, height, placedWidth, placedHeight), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  try {
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"},"ReduceImageResolution":{"type":"boolean","value":"true"},"MaxImageResolution":{"type":"long","value":"100"}}', "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().includes("Before image"));
    assert.ok(pdf.extractText().includes("After image"));
    const images = pdf.getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, 1);
    const image = images[0]!;
    assert.deepEqual([image.width, image.height], expected);
    assert.deepEqual([image.matrix[0], image.matrix[3]], [placedWidth, placedHeight]);
    if (width <= 50 || height <= 50) {
      const source = decodePngImage(readZipArchiveEntries(input).get("word/media/image.png")!);
      assert.deepEqual(image.decodedRgba, source.data, "retain every source color and alpha sample");
    }
  } finally {await fs.destroy();}
});

// Recorded LibreOffice WASM 24.8.8 at 72 DPI and 144pt square placement:
// allow four pixels of overage before proportional downsampling starts.
for (const [width, height, expected] of [
  [144, 144, [144, 144]], [145, 145, [145, 145]],
  [148, 148, [148, 148]], [149, 149, [144, 144]],
  [148, 144, [148, 144]], [149, 144, [144, 139]],
  [144, 148, [144, 148]], [144, 149, [139, 144]]
] as const) it(`allows four pixels of PDF reduction tolerance for ${width}x${height}`, async () => {
  const {decodePngImage} = await import("@poe-code/image-ast");
  const {readZipArchiveEntries} = await import("./index.js");
  const input = document(width, height, 144, 144), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  try {
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"},"ReduceImageResolution":{"type":"boolean","value":"true"},"MaxImageResolution":{"type":"long","value":"72"}}', "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().includes("Before image"));
    assert.ok(pdf.extractText().includes("After image"));
    const images = pdf.getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, 1);
    const image = images[0]!;
    assert.deepEqual([image.width, image.height], expected);
    assert.deepEqual([image.matrix[0], image.matrix[3]], [144, 144]);
    if (expected[0] === width && expected[1] === height) {
      const source = decodePngImage(readZipArchiveEntries(input).get("word/media/image.png")!);
      assert.deepEqual(image.decodedRgba, source.data, "retain every source color and alpha sample");
    }
  } finally {await fs.destroy();}
});
