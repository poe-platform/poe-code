import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFDocument, PDFName, PDFArray } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, createSofficeCommand, runSofficeCliSync } from "./index.js";

const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  ['First', 'Second'].map((text, index) => `<w:p><w:pPr>${index ? '<w:pageBreakBefore/>' : ''}<w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join('') +
  '<w:sectPr><w:pgSz w:w="10000" w:h="14000"/></w:sectPr></w:body></w:document>')});

// Destinations recorded from LibreOffice WASM 24.8.8.0.0 in the regression fixture.
for (const route of ['sync', 'command'] as const) {
  async function convert(options: Record<string, unknown>) {
    const args = ['--convert-to', `pdf:writer_pdf_Export:${JSON.stringify(options)}`, '/input.docx'];
    const files = new Map([['/input.docx', input]]);
    if (route === 'sync') {
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get('/input.docx'), input);
      return PDFDocument.load(files.get('/input.pdf')!);
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/input.docx', input);
      const result = await createSofficeCommand().execute({command: 'soffice', cwd: '/', env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, '/input.docx'), input);
      return PDFDocument.load(await readFuseFile(fs, '/input.pdf'));
    } finally { await fs.destroy(); }
  }
  for (const range of [undefined, '2,1,2']) for (const [mode, zoom, kind] of [
    [0, 150, '/XYZ'], [1, 100, '/Fit'], [2, 100, '/FitH'], [3, 100, '/FitBH'], [4, 75, '/XYZ'], [4, 150, '/XYZ']
  ] as const) it(`PDF opening mode ${mode}, zoom ${zoom}, range ${range} (${route})`, async () => {
    // Keep tagging constant when comparing page content across viewer settings.
    const selection = {UseTaggedPDF: false, ...(range ? {PageRange: range} : {})};
    const baseline = await convert(selection);
    const pdf = await convert({...selection, Magnification: {type: 'long', value: mode}, Zoom: {type: 'long', value: zoom}});
    const dest = pdf.catalog.lookup(PDFName.of('OpenAction'), PDFArray);
    assert.equal(dest.get(0).toString(), pdf.getPage(0).ref.toString());
    assert.equal(dest.get(1).toString(), kind);
    assert.deepEqual(dest.asArray().slice(2).map(value => value.toString()), mode === 1 ? [] : mode === 2 || mode === 3 ? [String(Math.trunc(pdf.getPage(0).getHeight() * 1000) / 1000)] : ['null', 'null', String(mode === 0 ? 0 : zoom / 100)]);
    assert.equal(pdf.getPageCount(), baseline.getPageCount());
    for (const [index, page] of pdf.getPages().entries()) {
      assert.deepEqual(page.getSize(), baseline.getPage(index).getSize());
      const content = (document: PDFDocument) => {
        const contents = document.context.lookup(document.getPage(index).node.get(PDFName.of('Contents')));
        return contents instanceof PDFArray ? contents.asArray().map(ref => document.context.lookup(ref)?.toString()) : contents?.toString();
      };
      assert.deepEqual(content(pdf), content(baseline));
    }
    assert.ok(pdf.catalog.get(PDFName.of('Outlines')));
  });
}
