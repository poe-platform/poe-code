import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDict, PDFDocument, PDFHexString, PDFName, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/docx-pdf-hyperlink-fields.json" with {type: "json"};

for (const expected of reference.cases) it(`preserves recorded PDF field link destinations and label boundaries: ${expected.file}`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hyperlink-fields/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch link destinations");});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.pdf", new TextEncoder().encode("previous PDF"));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/source.pdf"), pdf = PdfDocument.load(output);
    const independent = await PDFDocument.load(output);
    assert.equal(pdf.pageCount, expected.pages.length);
    for (const [index, page] of expected.pages.entries()) {
      const display = pdf.getPage(index).evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), page.text.trimEnd());
      const annotations = independent.getPage(index).node.Annots();
      assert.equal(annotations?.size() ?? 0, page.links.length);
      assert.equal(display.annotations.length, page.links.length);
      for (const [linkIndex, link] of page.links.entries()) {
        const annotation = annotations!.lookup(linkIndex, PDFDict);
        assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
        assert.equal(annotation.has(PDFName.of("Dest")), false);
        const action = annotation.lookup(PDFName.of("A"), PDFDict);
        assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
        assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), link.uri);
        // Recorded rectangles use a top-left origin; PDF uses bottom-left.
        const height = independent.getPage(index).getHeight();
        const rect = [link.rect[0]!, height - link.rect[3]!, link.rect[2]!, height - link.rect[1]!];
        for (const [edge, value] of rect.entries()) assert.ok(Math.abs(display.annotations[linkIndex]!.rect[edge]! - value) < 0.1,
          `annotation edge ${edge}: ${display.annotations[linkIndex]!.rect[edge]} vs ${value}`);
      }
      const linkedText = display.glyphs.filter(glyph => {
        const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
        return display.annotations.some(link => x > link.rect[0] && x < link.rect[2] && y > link.rect[1] && y < link.rect[3]);
      }).map(glyph => glyph.unicode).join("");
      assert.equal(linkedText, page.links.length ? "Open guide" : "");
      assert.ok(display.glyphs.every(glyph => glyph.fontName === "LiberationSans" && glyph.fontSize === 12));
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
    assert.equal(fetch.mock.callCount(), 0);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "output limit", "cancel publication"] as const)
it(`keeps field PDF storage bounded, releases scratch files and publishes atomically (${mode})`, async t => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="w"><w:body><w:p>'
    + '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK "https://example.org/guide?topic=one&amp;lang=en#part"</w:instrText></w:r>'
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Open </w:t></w:r>'
    + '<w:r><w:rPr><w:i/></w:rPr><w:t>guide</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
    + '</w:p></w:body></w:document>')});
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const previous = encode("previous PDF");
  let intercepted = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "cancel publication") {
        const chunks = args[2];
        args[2] = (async function* () {for await (const bytes of chunks) {intercepted = true; controller.abort(); yield bytes;}})();
      }
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.pdf", previous);
    const pending = createSofficeCommand(mode === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/source.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    if (mode === "success") {
      assert.equal((await pending).exitCode, 0);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.deepEqual(display.annotations.map(link => link.uri), ["https://example.org/guide?topic=one&lang=en#part"]);
      assert.equal(display.glyphs.filter(glyph => glyph.fontName.endsWith("-Bold")).map(glyph => glyph.unicode).join(""), "Open ");
      assert.equal(display.glyphs.filter(glyph => glyph.fontName.endsWith("-Italic")).map(glyph => glyph.unicode).join(""), "guide");
    } else {
      await assert.rejects(async () => pending, mode === "output limit" ? {name: "RangeError"} : {name: "AbortError"});
      assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    }
    assert.equal(intercepted, mode === "cancel publication");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await fs.destroy();}
});
