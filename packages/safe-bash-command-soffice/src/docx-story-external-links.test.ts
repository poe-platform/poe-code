import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, PDFHexString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import reference from "./fixtures/docx-story-external-links/reference.json" with {type: "json"};
import fieldReference from "./fixtures/docx-pdf-story-hyperlink-fields.json" with {type: "json"};

for (const sample of [...reference.cases, ...fieldReference.cases]) it(`preserves recorded external link ownership in ${sample.name}`, async () => {
  const directory = sample.name.endsWith("-simple") || sample.name.endsWith("-complex") ? "docx-odt-hyperlink-fields" : "docx-story-external-links";
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${sample.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["output", "source.docx"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["source.pdf"]);
    const output = await readFuseFile(fs, "/output/source.pdf"), pdf = await PDFDocument.load(output), display = PdfDocument.load(output);
    assert.equal(pdf.getPageCount(), sample.pages.length);
    for (const [index, page] of pdf.getPages().entries()) {
      const expected = sample.pages[index]!, glyphs = display.getPage(index).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text.split("\n").join(""));
      assert.ok(glyphs.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === 12));
      const annotations = page.node.Annots();
      assert.equal(annotations?.size() ?? 0, expected.links.length);
      for (const [linkIndex, link] of expected.links.entries()) {
        const annotation = annotations!.lookup(linkIndex, PDFDict), action = annotation.lookup(PDFName.of("A"), PDFDict);
        assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
        assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
        assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), link.uri);
        const bounds = annotation.lookup(PDFName.of("Rect"), PDFArray);
        const rect = Array.from({length: 4}, (_, edge) => bounds.lookup(edge, PDFNumber).asNumber());
        const recorded = [link.rect[0]!, page.getHeight() - link.rect[3]!, link.rect[2]!, page.getHeight() - link.rect[1]!];
        for (let edge = 0; edge < 4; edge++) assert.ok(Math.abs(rect[edge]! - recorded[edge]!) < 0.25, `link edge ${edge}: ${rect[edge]} vs ${recorded[edge]}`);
        assert.equal(glyphs.filter(glyph => {
          const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
          return x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!;
        }).map(glyph => glyph.unicode).join(""), "Open guide", "adjacent plain text stays unlinked");
      }
    }
  } finally {await fs.destroy();}
});
