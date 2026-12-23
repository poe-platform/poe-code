import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {renderDocxStory} from "./docx-stories.js";

const encode = (text: string) => new TextEncoder().encode(text);
const pixels = Uint8Array.from({length: 80 * 40 * 4}, (_, index) => index % 4 === 3 || index % 4 === (Math.floor(index / 4) % 80 < 40 ? 0 : 2) ? 255 : 0);
const png = encodePng({width: 80, height: 40, data: pixels.slice()});
const relationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function document(kind: "header" | "footer", attributes: string) {
  const tag = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w" xmlns:r="r"><w:body><w:p><w:r><w:t>Page one</w:t></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Page two</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="${relationship}/${kind}" Target="${kind}.xml"/></Relationships>`),
    [`word/${kind}.xml`]: encode(`<w:${tag} xmlns:w="w" xmlns:wp="wp" xmlns:a="a" xmlns:r="r"><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>BEFORE</w:t><w:drawing><wp:inline ${attributes}><wp:extent cx="609600" cy="304800"/><a:blip r:embed="picture"/></wp:inline></w:drawing><w:t>After</w:t></w:r></w:p></w:${tag}>`),
    [`word/_rels/${kind}.xml.rels`]: encode(`<Relationships><Relationship Id="picture" Type="${relationship}/image" Target="media/image.png"/></Relationships>`),
    "word/media/image.png": png
  });
}
async function convert(input: Uint8Array, mode: "sync" | "file" | "command") {
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  if (mode === "sync") {
    const files = new Map([["/doc.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/doc.docx"), input);
    return files.get("/doc.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  await writeFuseFile(fs, "/doc.pdf", encode("previous output"));
  let diagnostic = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  return readFuseFile(fs, "/doc.pdf");
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// embedded LibreOfficeDev 24.8.8.0.0 WASM. Deltas from both0 on both pages:
// omitted: image +9.05pt, After +18.10pt; left0/right0: After +9.05pt;
// bothpositive (raw 10/20pt) equals both0. Independent baseline residuals are excluded.
for (const mode of ["sync", "file"] as const) for (const kind of ["header", "footer"] as const)
  it(`applies independently omitted ${kind} picture distances on repeated pages (${mode})`, async () => {
    const control = PdfDocument.load(await convert(document(kind, 'distL="0" distR="0"'), mode));
    for (const [attributes, imageDelta, afterDelta] of [
      ["", 9.05, 18.1], ['distL="0"', 0, 9.05], ['distR="0"', 9.05, 9.05],
      ['distL="0" distR="0"', 0, 0], ['distL="127000" distR="254000"', 0, 0]
    ] as const) {
      const pdf = PdfDocument.load(await convert(document(kind, attributes), mode));
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < 2; page++) {
        const display = pdf.getPage(page).evaluateDisplayList(), baseline = control.getPage(page).evaluateDisplayList();
        assert.equal(display.images.length, 1);
        const image = display.images[0]!, baseImage = baseline.images[0]!;
        const after = display.glyphs.find(glyph => glyph.unicode === "A")!, baseAfter = baseline.glyphs.find(glyph => glyph.unicode === "A")!;
        assert.ok(Math.abs(image.matrix[4]! - baseImage.matrix[4]! - imageDelta) < 0.001, `image ${attributes}`);
        assert.ok(Math.abs(after.matrix[4]! - baseAfter.matrix[4]! - afterDelta) < 0.001, `After ${attributes}`);
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        assert.equal(image.matrix[5], baseImage.matrix[5]);
        assert.equal(after.baselineY, baseAfter.baselineY);
        assert.deepEqual(image.decodedRgba, pixels);
        assert.equal(pdf.getPage(page).extractText(), control.getPage(page).extractText());
        assert.deepEqual(display.glyphs.filter(glyph => glyph.matrix[4]! < baseImage.matrix[4]!), baseline.glyphs.filter(glyph => glyph.matrix[4]! < baseImage.matrix[4]!));
      }
    }
  });

it("keeps command and retained file output identical for default story picture distances", async () => {
  const input = document("header", "");
  assert.deepEqual(await convert(input, "command"), await convert(input, "file"));
});

it("counts story image distances in wrapping, alignment, tab measurement and retained bounds", () => {
  for (const margins of [{left: 0, right: 0}, {left: 9.05, right: 0}, {left: 0, right: 9.05}, {left: 9.05, right: 9.05}]) {
    const image = {image: "picture", width: 48, height: 24, margins};
    const width = 48 + margins.left + margins.right;
    const lines = renderDocxStory([image, image, {text: "\n"}], 100, 200, 1, 1);
    assert.equal(lines.length, width > 50 ? 2 : 1);
    assert.equal(lines[0]!.runs[0]!.x, margins.left);
    const centered = renderDocxStory([{alignment: "center"}, image, {text: "\n"}], 100, 200, 1, 1);
    assert.equal(centered[0]!.runs[0]!.x, (100 - width) / 2 + margins.left);
    const tabbed = renderDocxStory([{alignment: "left", tabStops: [{position: 90, alignment: "right"}]}, {text: "\t"}, image, {text: "\n"}], 100, 200, 1, 1);
    assert.equal(tabbed[0]!.runs.find(run => "image" in run)!.x, 90 - width + margins.left);
    for (const parts of [[{text: "A"}, image, {text: "\n"}], [image, {text: "A\n"}]]) {
      const wrapped = renderDocxStory(parts, 70, 200, 1, 1, "decimal", false, text => text.length * 20);
      assert.equal(wrapped.length, width > 50 ? 2 : 1, "distances wrap both the image and following text");
    }
    const scaled = renderDocxStory([{...image, width: 120, height: 60}, {text: "\n"}], 100, 200, 1, 1)[0]!.runs[0]!;
    assert.ok("image" in scaled);
    assert.equal(scaled.width + margins.left + margins.right, 100);
    assert.equal(scaled.height, scaled.width / 2);
    if (width > 50) assert.throws(() => renderDocxStory([image, image, {text: "\n"}], 100, 35, 1, 1), /does not fit/);
    else assert.doesNotThrow(() => renderDocxStory([image, image, {text: "\n"}], 100, 35, 1, 1));
  }
});
