import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-page/reference.json" with {type: "json"};

for (const kind of ["png", "jpeg"]) it(`places ODT ${kind} pictures on their authored PDF page`, async () => {
  let control: PdfDocument | undefined;
  for (const mode of ["page", "page-offset", "page2", "no-picture", "page-alone", "inline"]) {
    const name = `${kind}-${mode}.odt`;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${mode === "page2" ? "odt-floating-flow" : "odt-docx-page-picture"}/${name}`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      const expected = reference.cases.find(value => value.input === name)!;
      assert.equal(pdf.pageCount, expected.pages.length, name);
      for (const [index, page] of expected.pages.entries()) {
        const actual = pdf.getPage(index), display = actual.evaluateDisplayList();
        assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), page.text, name);
        assert.equal(display.images.length, page.images.length, `${name}: page ${index + 1} image count`);
        // Inline flow and baseline rounding are separate behaviors. Page anchors
        // retain the recorded coordinates, dimensions and original pixels.
        if (mode.startsWith("page")) for (const [imageIndex, image] of display.images.entries()) {
          const bounds = page.images[imageIndex]!.bounds;
          const actualBounds = [image.matrix[4]!, actual.height - image.matrix[5]! - image.matrix[3]!, image.matrix[4]! + image.matrix[0]!, actual.height - image.matrix[5]!];
          for (const [coordinate, value] of bounds.entries())
            assert.ok(Math.abs(actualBounds[coordinate]! - value) < 0.06, `${name}: image coordinate ${coordinate}`);
          if (control) assert.deepEqual(image.decodedRgba, control.getPage(0).evaluateDisplayList().images[0]!.decodedRgba);
        }
        if (control && ["page-offset", "page2"].includes(mode))
          assert.deepEqual(display.glyphs, control.getPage(index).evaluateDisplayList().glyphs, "page assignment preserves source text layout");
      }
      if (mode === "page") control = pdf;
    } finally { await fs.destroy(); }
  }
});

it("honors the assigned ODT picture page through the map SDK", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-floating-flow/png-page2.odt", import.meta.url)));
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0);
  assert.equal(pdf.getPage(1).evaluateDisplayList().images.length, 1);
});

for (const run of [runSofficeCli, runSofficeCliSync]) it(`routes multiple and backward page anchors without extra pages (${run.name})`, async t => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-page-picture/png-page.odt", import.meta.url)));
  const image = [...readZipArchiveEntries(source)].find(([name]) => name.startsWith("Pictures/"))![1];
  const frame = (page: number, x: number) => `<draw:frame text:anchor-type="page" text:anchor-page-number="${page}" svg:x="${x}pt" svg:y="108pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame>`;
  const write = PagedStorage.prototype.write;
  let largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    await write.call(this, position, bytes);
  });
  let control: PdfDocument | undefined;
  for (const assigned of [false, true]) {
    const input = createStoredZipArchive({
      "content.xml": new TextEncoder().encode(`<office xmlns:office="office" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink"><office:body><office:text><text:p>Before${frame(assigned ? 2 : 0, 72)}</text:p>${"<text:p>Body marker</text:p>".repeat(60)}<text:p>After${frame(assigned ? 1 : 0, 144)}${frame(assigned ? 1 : 0, 216)}${assigned ? frame(4294967295, 288) : ""}</text:p></office:text></office:body></office>`),
      "image.png": image
    });
    const files = new Map([["/input.odt", input]]);
    const result = await run(["--convert-to", 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}', "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.ok(pdf.pageCount >= 2);
    if (!assigned) {control = pdf; continue;}
    assert.equal(pdf.pageCount, control!.pageCount, "page anchors never manufacture document pages");
    for (let index = 0; index < pdf.pageCount; index++) {
      const display = pdf.getPage(index).evaluateDisplayList();
      assert.deepEqual(display.glyphs.map(({unicode, matrix, bbox}) => ({unicode, matrix, bbox})),
        control!.getPage(index).evaluateDisplayList().glyphs.map(({unicode, matrix, bbox}) => ({unicode, matrix, bbox})));
      assert.deepEqual(display.images.map(image => image.matrix[4]), index === 0 ? [144, 216] : index === 1 ? [72] : []);
    }
  }
  assert.ok(largestWrite <= 16384, `largest retained storage write: ${largestWrite}`);
});
