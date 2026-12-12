import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

async function convert(input: Uint8Array, range?: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({PageRange: range, UseTaggedPDF: true})}`, "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PDFDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally { await fs.destroy(); }
}

function annotations(pdf: PDFDocument) {
  return pdf.getPages().flatMap(page => {
    const values = page.node.Annots();
    return Array.from({length: values?.size() ?? 0}, (_, index) => {
      const ref = values!.get(index);
      assert.ok(ref instanceof PDFRef && ref.objectNumber > 0, "annotations need positive, independently editable object references");
      return {ref, value: values!.lookup(index, PDFDict)};
    });
  });
}

function contents(pdf: PDFDocument, page: number) {
  const stream = pdf.getPage(page).node.lookup(PDFName.of("Contents"));
  assert.ok(stream instanceof PDFRawStream);
  return decodePDFRawStream(stream).decode();
}

async function editAndReopen(pdf: PDFDocument) {
  const before = annotations(pdf);
  assert.equal(new Set(before.map(({ref}) => ref.toString())).size, before.length);
  const originals = before.map(({value}) => value.toString());
  for (const [index, {ref, value}] of before.entries()) {
    const edited = value.clone();
    const action = value.lookupMaybe(PDFName.of("A"), PDFDict)?.clone();
    if (action) {
      if (action.get(PDFName.of("S")) === PDFName.of("URI")) action.set(PDFName.of("URI"), PDFString.of(`https://edited.example/${index}`));
      else action.set(PDFName.of("D"), pdf.context.obj([pdf.getPage(0).ref, PDFName.of("Fit")]));
      edited.set(PDFName.of("A"), action);
    } else edited.set(PDFName.of("Contents"), PDFString.of(`Edited ${index}`));
    pdf.context.assign(ref, edited);
    const reopened = await PDFDocument.load(await pdf.save());
    const after = annotations(reopened);
    for (let page = 0; page < pdf.getPageCount(); page++) assert.deepEqual(contents(reopened, page), contents(pdf, page));
    assert.equal(after[index]!.value.toString(), edited.toString());
    for (let other = 0; other < before.length; other++) if (other !== index) assert.equal(after[other]!.value.toString(), originals[other]);
    pdf.context.assign(ref, value);
  }
}

for (const kind of ["internal", "external"]) it(`makes the recorded ODT ${kind} link independently editable`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-navigation-${kind}-link.odt`, import.meta.url)));
  const pdf = await convert(input);
  assert.equal(annotations(pdf).length, 1);
  const action = annotations(pdf)[0]!.value.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.get(PDFName.of("S")), PDFName.of(kind === "internal" ? "GoTo" : "URI"));
  await editAndReopen(pdf);
});

const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text>${[0, 1].map(page => `<text:p${page ? ' text:style-name="Break"' : ''}><text:bookmark text:name="target${page}"/>Page ${page}<office:annotation><text:p>Note ${page}</text:p></office:annotation> <text:a xlink:href="#target0">First</text:a> <text:a xlink:href="#target1">Second</text:a> <text:a xlink:href="https://example.com/${page}">External</text:a> <text:a xlink:href="#missing">Missing</text:a></text:p>`).join("")}</office:text></office:body></office:document-content>`)});

for (const [range, order] of [[undefined, [0, 1]], ["2", [1]], ["2,1,2", [1, 0, 1]]] as const) it(`keeps links and comments distinct with page selection ${range ?? "all"}`, async () => {
  const original = await convert(input), pdf = await convert(input, range);
  assert.equal(pdf.getPageCount(), order.length);
  for (const [index, source] of order.entries()) {
    assert.deepEqual(contents(pdf, index), contents(original, source));
    const entries = pdf.getPage(index).node.Annots()!;
    assert.equal(entries.size(), 2 + new Set(order).size);
    const sourceEntries = original.getPage(source).node.Annots()!;
    for (let entry = 0; entry < entries.size(); entry++) {
      const value = entries.lookup(entry, PDFDict), action = value.lookupMaybe(PDFName.of("A"), PDFDict);
      if (action?.get(PDFName.of("S")) === PDFName.of("GoTo")) {
        const dest = action.lookup(PDFName.of("D"), PDFArray);
        assert.ok(pdf.getPages().some(page => page.ref.toString() === dest.get(0)?.toString()));
        const target = order.length === 1 ? 1 : entry - 1;
        assert.equal(dest.get(0)?.toString(), pdf.getPage(order.findIndex(page => page === target)).ref.toString());
        assert.equal(value.lookup(PDFName.of("Rect"))!.toString(), sourceEntries.lookup(target + 1, PDFDict).lookup(PDFName.of("Rect"))!.toString());
      } else if (action) {
        assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), `https://example.com/${source}`);
        assert.equal(value.lookup(PDFName.of("Rect"))!.toString(), sourceEntries.lookup(3, PDFDict).lookup(PDFName.of("Rect"))!.toString());
      } else assert.equal(value.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), `Note ${source}`);
    }
  }
  await editAndReopen(pdf);
});
