import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

// DOCX inputs (unused styles removed) and corrected ODT controls from LibreOffice WASM 2.7.2.
// Each recorded control reread is pixel/text exact against the oracle washout.
for (const story of ["body", "header", "footer"] as const) {
  for (const mode of story === "body" ? ["washout", "plain", "combined-light", "combined-dark"] : ["washout", "plain"]) {
    it(`retains editable DOCX picture washout through the public command (${story}, ${mode})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-picture-washout/${story}-${mode}.docx`, import.meta.url)));
      const original = input.slice(), fs = createMemoryFuseFileSystem();
      const convert = async (path: string, format: string) => {
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/", path]),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
        assert.equal(result.exitCode, 0);
      };
      try {
        await writeFuseFile(fs, "/source.docx", input);
        await convert("/source.docx", "odt");
        const output = await readFuseFile(fs, "/source.odt"), entries = readZipArchiveEntries(output);
        const nodes = ["content.xml", "styles.xml"].flatMap(name => [...elements(parseXml(decode(entries.get(name))))]);
        const frames = nodes.filter(node => node.localName === "frame");
        assert.equal(frames.length, 1);
        const frame = frames[0]!;
        assert.equal(attr(frame, "width"), "48pt");
        assert.equal(attr(frame, "height"), "24pt");
        assert.equal(attr(frame, "anchor-type"), "as-char");
        assert.equal(attr(frame, "transform"), undefined);
        const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
        const properties = style.children.find(node => node.localName === "graphic-properties")!;
        assert.equal(attr(properties, "color-mode") ?? "standard", mode === "washout" ? "watermark" : "standard");
        assert.equal(attr(properties, "luminance") ?? "0%", "0%");
        assert.equal(attr(properties, "contrast") ?? "0%", "0%");
        const image = frame.children.find(node => node.localName === "image")!;
        const bitmap = entries.get(attr(image, "href")!)!;
        const source = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
        const pixels = decodePngImage(bitmap), sourcePixels = decodePngImage(source);
        assert.deepEqual([pixels.width, pixels.height], [80, 40]);
        const alpha = pixels.data.filter((_, index) => index % 4 === 3);
        assert.deepEqual(alpha, sourcePixels.data.filter((_, index) => index % 4 === 3));
        assert.equal(alpha.filter(value => value === 0).length, 800);
        assert.equal(alpha.filter(value => value === 255).length, 2400);
        if (mode === "washout" || mode === "plain") assert.deepEqual(bitmap, source);
        else {
          // Recorded first bar for ordinary +10/-15 and -10/+15 combined tone.
          assert.deepEqual([...pixels.data.subarray(0, 3)], mode === "combined-light" ? [70, 97, 124] : [0, 25, 63]);
          assert.notDeepEqual(bitmap, source);
        }
        assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);

        if (mode === "washout") {
          const reference = new Uint8Array(await readFile(new URL(`./fixtures/docx-picture-washout/${story}-washout.odt`, import.meta.url)));
          await writeFuseFile(fs, "/reference.odt", reference);
          const format = 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}';
          await convert("/source.odt", format);
          await convert("/reference.odt", format);
          const actualPdf = PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
          const referencePdf = PdfDocument.load(await readFuseFile(fs, "/reference.pdf"));
          assert.equal(actualPdf.pageCount, referencePdf.pageCount);
          for (let index = 0; index < referencePdf.pageCount; index++) {
            const actual = actualPdf.getPage(index), expected = referencePdf.getPage(index);
            const display = actual.evaluateDisplayList();
            assert.deepEqual(display.glyphs, expected.evaluateDisplayList().glyphs);
            assert.equal(display.images.length, story === "body" && index > 0 ? 0 : 1);
            assert.deepEqual(actual.renderToBitmap({scale: 1}), expected.renderToBitmap({scale: 1}));
          }
          assert.deepEqual(await readFuseFile(fs, "/source.odt"), output);
        }
      } finally {await fs.destroy();}
    });
  }
}
