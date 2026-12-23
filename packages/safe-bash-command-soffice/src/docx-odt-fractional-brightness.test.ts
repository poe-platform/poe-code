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

// DOCX inputs (unused styles removed) and corrected ODTs recorded with LibreOffice WASM 2.7.2.
// The recorded fractional ODT rereads match the oracle on every page, including text.
for (const [mode, luminance] of [["fraction-light", "19%"], ["fraction-dark", "-19%"],
  ["light", "20%"], ["dark", "-20%"], ["plain", undefined]] as const)
it(`truncates single DOCX brightness toward zero without changing the bitmap (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-fractional-brightness/${mode}.docx`, import.meta.url)));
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
    const nodes = [...elements(parseXml(decode(entries.get("content.xml"))))];
    const frames = nodes.filter(node => node.localName === "frame");
    assert.equal(frames.length, 1);
    const frame = frames[0]!;
    assert.equal(attr(frame, "width"), "48pt");
    assert.equal(attr(frame, "height"), "24pt");
    assert.equal(attr(frame, "anchor-type"), "as-char");
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    const properties = style.children.find(node => node.localName === "graphic-properties")!;
    assert.equal(attr(properties, "luminance"), luminance);
    assert.equal(attr(properties, "contrast") ?? "0%", "0%");
    const image = frame.children.find(node => node.localName === "image")!;
    const bitmap = entries.get(attr(image, "href")!)!;
    const source = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
    assert.deepEqual(bitmap, source);
    const pixels = decodePngImage(bitmap);
    assert.deepEqual([pixels.width, pixels.height], [80, 40]);
    const alpha = pixels.data.filter((_, index) => index % 4 === 3);
    assert.equal(alpha.filter(value => value === 0).length, 800);
    assert.equal(alpha.filter(value => value === 255).length, 2400);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);

    if (mode === "fraction-light" || mode === "fraction-dark") {
      const expected = new Uint8Array(await readFile(new URL(`./fixtures/docx-fractional-brightness/${mode}.odt`, import.meta.url)));
      await writeFuseFile(fs, "/reference.odt", expected);
      const format = 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}';
      await convert("/source.odt", format);
      await convert("/reference.odt", format);
      const actualPdf = PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
      const referencePdf = PdfDocument.load(await readFuseFile(fs, "/reference.pdf"));
      assert.equal(actualPdf.pageCount, referencePdf.pageCount);
      for (let index = 0; index < referencePdf.pageCount; index++) {
        const actual = actualPdf.getPage(index), reference = referencePdf.getPage(index);
        assert.deepEqual(actual.evaluateDisplayList().glyphs, reference.evaluateDisplayList().glyphs);
        assert.deepEqual(actual.renderToBitmap({scale: 1}), reference.renderToBitmap({scale: 1}));
      }
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), output);
    }
  } finally {await fs.destroy();}
});
