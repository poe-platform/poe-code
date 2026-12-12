import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const pixels = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255);
const png = encodePng({width: 2, height: 1, data: pixels.slice()});
const picture = (attributes: string) => `<w:r><w:drawing><wp:inline ${attributes}><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r>`;
function document(attributes: string, pair = false, separator = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:r="r"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p>${picture(attributes)}${pair ? separator + picture('distL="0" distR="0"') : ""}</w:p><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${(pair ? 473 : 612) * 20}" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": png
  });
}

for (const mode of ["command", "file", "sync", "async"] as const) {
  async function convert(input: Uint8Array) {
    const original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const memory = mode === "sync" || mode === "async";
    assert.deepEqual(memory ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), original);
    if (!memory) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    const pdf = PdfDocument.load(memory ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  }

  it(`matches WASM omitted versus explicit inline picture distances (${mode})`, async () => {
    // Recorded @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8.8.0.0),
    // source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: 319 hundredths of a mm rounds to 181 twips.
    // Attribute presence resets the corresponding inline margin, even when nonzero.
    let glyphs: unknown, imageY: number | undefined;
    for (const [attributes, x] of [
      ["", 99.05], ['distT="0" distB="0"', 99.05], ['distR="0"', 99.05],
      ['distL="0"', 90], ['distL="228600"', 90],
      ['distT="0" distB="0" distL="0" distR="0"', 90]
    ] as const) {
      const display = await convert(document(attributes));
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      assert.deepEqual(image.matrix.slice(0, 5), [144, 0, 0, 72, x]);
      assert.deepEqual(image.decodedRgba, pixels);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
      if (glyphs) { assert.deepEqual(display.glyphs, glyphs); assert.equal(image.matrix[5], imageY); }
      else { glyphs = display.glyphs; imageY = image.matrix[5]; }
    }
  });

  it(`counts the default right margin when wrapping adjacent inline pictures (${mode})`, async () => {
    // 293pt text width fits two 144pt pictures, but not a default 9.05pt right margin.
    for (const right of [undefined, "0", "228600"]) {
      const display = await convert(document(`distL="0"${right === undefined ? "" : ` distR="${right}"`}`, true));
      assert.equal(display.images.length, 2);
      const [first, second] = display.images;
      assert.deepEqual(first!.matrix.slice(0, 5), [144, 0, 0, 72, 90]);
      assert.deepEqual(second!.matrix.slice(0, 5), [144, 0, 0, 72, right === undefined ? 90 : 234]);
      assert.equal(first!.matrix[5]! - second!.matrix[5]!, right === undefined ? 72 : 0);
      for (const image of display.images) assert.deepEqual(image.decodedRgba, pixels);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
    }
  });

  it(`ends adjacent picture flow at intervening text (${mode})`, async () => {
    const display = await convert(document('distL="0" distR="0"', true, '<w:r><w:t>Between</w:t></w:r>'));
    assert.deepEqual(display.images.map(image => image.matrix[4]), [90, 90]);
    assert.ok(display.images[0]!.matrix[5]! > display.images[1]!.matrix[5]!);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeBetweenAfter");
  });
}
