import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import references from "./fixtures/docx-image-bounds/wasm.json" with {type: "json"};

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev
// 24.8.8.0.0). Fixtures omit unused styles and previews; document and media
// bytes are retained. Writer reserves the rotated snap height, but its horizontal
// advance uses the MSO base rectangle (width/height swap at 45..135 degrees).
for (const mode of ["sync", "command"] as const) for (const reference of references)
  it(`reserves rotated inline picture bounds (${reference.name}, ${mode})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-image-bounds/${reference.name}.docx`, import.meta.url)));
    const original = input.slice(), parts = readZipArchiveEntries(input);
    const source = decodePngImage([...parts].find(([name]) => name.startsWith("word/media/") && name.endsWith(".png"))![1]);
    const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "--outdir", "/", "/doc.docx"];
      let stderr = "";
      const result = mode === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(files.get("/doc.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
      const pdf = PdfDocument.load(mode === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, reference.pages);
      const page = pdf.getPage(0), display = page.evaluateDisplayList(), images = display.images;
      assert.equal(images.length, 1);
      const glyphs = [...display.glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4]! - b.matrix[4]!);
      const image = images[0]!, [a, b, c, d, e, f] = image.matrix;
      const xs = [e, e + a, e + c, e + a + c], ys = [f, f + b, f + d, f + b + d];
      const bbox = [Math.min(...xs), page.height - Math.max(...ys), Math.max(...xs), page.height - Math.min(...ys)];
      // One Writer twip plus PDF decimal serialization; do not compare its
      // prerotated bitmap matrix with our original-pixel placement matrix.
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(bbox[i]! - reference.bbox[i]!) <= 0.06, `bbox ${bbox} vs ${reference.bbox}`);
      const radians = reference.rotation * Math.PI / 180, flip = reference.name === "mirror" ? -1 : 1;
      const orientation = [flip * reference.width * Math.cos(radians), -flip * reference.width * Math.sin(radians), reference.height * Math.sin(radians), reference.height * Math.cos(radians)];
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(image.matrix[i]! - orientation[i]!) < 0.001, "preserve clockwise rotation and reflection");
      assert.deepEqual([image.width, image.height], [source.width, source.height]);
      assert.deepEqual(image.decodedRgba, source.data, "rotation must retain original decoded pixels without another raster");
      assert.equal(glyphs.map(g => g.unicode).join(""), reference.text.map(s => s.text).join(""));
      let offset = 0;
      for (const span of reference.text) {
        const run = glyphs.slice(offset, offset + span.text.length); offset += span.text.length;
        assert.ok(Math.abs(run[0]!.matrix[4]! - span.x) <= 0.051, `text x ${run[0]!.matrix[4]} vs ${span.x}`);
        for (const glyph of run) assert.ok(Math.abs(page.height - glyph.baselineY - span.y) <= 0.051, `baseline ${page.height - glyph.baselineY} vs ${span.y}`);
        if (span.text === "Before") assert.ok(page.height - run[0]!.baselineY < bbox[1]!);
        if (span.text === "After") assert.ok(page.height - run[0]!.baselineY > bbox[3]!);
      }
    } finally {await fs.destroy();}
  });

for (const [columns, shaped] of [[2, false], [3, false], [2, true]] as const) for (const convert of [runSofficeCliSync, runSofficeCli])
  it(`fits unequal rotated pictures using their inline slots in ${columns} columns${shaped ? " with shaped text" : ""} (${convert.name})`, async () => {
    const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-image-bounds/quarter.docx", import.meta.url)));
    const media = readZipArchiveEntries(source).get("word/media/image.png")!;
    const encode = (value: string) => new TextEncoder().encode(value);
    const drawing = (width: number, height: number) => `<w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="${width * 12700}" cy="${height * 12700}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill><pic:spPr><a:xfrm rot="5400000"><a:off x="0" y="0"/><a:ext cx="${width * 12700}" cy="${height * 12700}"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${shaped ? "<w:r><w:t>א</w:t></w:r>" : ""}${drawing(120, 72)}${drawing(36, 72)}</w:p><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/><w:cols w:num="${columns}" w:space="720"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
      "word/media/image.png": media
    });
    const original = input.slice(), files = new Map([["/doc.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/doc.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/doc.docx"), original);
    const page = PdfDocument.load(files.get("/doc.pdf")!).getPage(0), {images, glyphs} = page.evaluateDisplayList();
    assert.equal(images.length, 2);
    const first = images[0]!.matrix, second = images[1]!.matrix;
    assert.deepEqual(first.slice(0, 4), [0, -120, 72, 0]);
    assert.deepEqual(second.slice(0, 4), [0, -36, 72, 0]);
    if (shaped) assert.ok(first[4] > 72, "the picture follows shaped text");
    else assert.equal(first[4], 72);
    if (columns === 2) {
      assert.ok(Math.abs(second[4] - first[4] - 72) < 0.001, "the transformed slots fit together");
      assert.equal(first[5] - 120, second[5] - 36, "unequal images share a line baseline");
    } else {
      assert.equal(second[4], 72, "the second slot wraps inside the column");
      assert.equal(first[5] - 120, second[5], "the second line starts below the first picture");
    }
    assert.ok(glyphs.find(g => g.unicode === "A")!.baselineY < second[5] - 36, "After clears both pictures");
    for (const image of images) assert.deepEqual(image.decodedRgba, decodePngImage(media).data);
  });
