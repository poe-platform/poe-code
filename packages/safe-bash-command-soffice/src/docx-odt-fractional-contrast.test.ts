import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/docx-odt-fractional-contrast/reference.json" with {type: "json"};

const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

for (const expected of reference.cases) it(`retains whole-percent DOCX contrast and reference pixels (${expected.mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-odt-fractional-contrast/${expected.mode}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const output = await readFuseFile(fs, "/input.odt"), entries = readZipArchiveEntries(output);
    const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get("content.xml"))))];
    const frames = nodes.filter(node => node.localName === "frame");
    assert.equal(frames.length, 1);
    const frame = frames[0]!;
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(frame, "style-name"))!;
    const properties = style.children.find(node => node.localName === "graphic-properties")!;
    assert.equal(attr(properties, "contrast"), expected.contrast);
    assert.equal(attr(properties, "luminance"), undefined);
    assert.equal(attr(frame, "width"), "48pt");
    assert.equal(attr(frame, "height"), "24pt");
    assert.equal(attr(frame, "anchor-type"), "as-char");
    assert.equal(attr(frame, "transform"), undefined);
    const image = frame.children.find(node => node.localName === "image")!;
    const source = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
    assert.deepEqual(entries.get(attr(image, "href")!), source);

    const format = 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}';
    const reread = async (odt: Uint8Array) => {
      const files = new Map([["/input.odt", odt]]);
      const result = await runSofficeCli(["--headless", "--convert-to", format, "/input.odt"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(files.get("/input.odt"), odt);
      return PdfDocument.load(files.get("/input.pdf")!);
    };
    const pdf = await reread(output);
    assert.equal(pdf.pageCount, 2);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const rendered = display.images[0]!;
    assert.deepEqual([rendered.width, rendered.height], [80, 40]);
    assert.equal(hash(rendered.decodedRgba!.filter((_, i) => i % 4 !== 3)), expected.rgbSha256);
    assert.equal(hash(rendered.decodedRgba!.filter((_, i) => i % 4 === 3)), expected.alphaSha256);
    // These corrected ODTs were recorded as full-page pixel/text exact in
    // LibreOffice WASM. Compare both rereads through the same renderer.
    const recorded = new Uint8Array(await readFile(new URL(`./fixtures/docx-odt-fractional-contrast/${expected.mode}.odt`, import.meta.url)));
    const referencePdf = await reread(recorded);
    assert.equal(referencePdf.pageCount, pdf.pageCount);
    for (let page = 0; page < pdf.pageCount; page++) {
      const actual = pdf.getPage(page), expectedPage = referencePdf.getPage(page);
      assert.deepEqual(actual.evaluateDisplayList().glyphs, expectedPage.evaluateDisplayList().glyphs);
      assert.deepEqual(actual.renderToPng({scale: 1}), expectedPage.renderToPng({scale: 1}));
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), output);
    const files = ["input.docx", "input.odt"];
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), files.sort());
  } finally {await fs.destroy();}
});
