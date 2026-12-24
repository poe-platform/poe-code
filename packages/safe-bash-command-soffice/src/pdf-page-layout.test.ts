import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFArray, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const source = createStoredZipArchive({
  "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First page</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/><w:t>Second page</w:t></w:r></w:p></w:body></w:document>'),
  "docProps/core.xml": encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Layout title</dc:title><dc:creator>Layout author</dc:creator><dc:subject>Layout subject</dc:subject></cp:coreProperties>')
});

async function convert(route: string, options: Record<string, unknown>) {
  const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({ UseTaggedPDF: false, ...options })}`, "--outdir", "/output", "/input.docx"];
  if (route === "buffered") {
    const files = new Map([["/input.docx", source.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), source);
    return PDFDocument.load(files.get("/output/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    return PDFDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

function pages(pdf: PDFDocument) {
  return pdf.getPages().map(page => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map(ref => pdf.context.lookup(ref)) : contents ? [contents] : [];
    return {size: page.getSize(), contents: streams.map(stream => {
      assert.ok(stream instanceof PDFRawStream);
      return Array.from(decodePDFRawStream(stream).decode());
    })};
  });
}
function metadata(pdf: PDFDocument) {
  return [pdf.getTitle(), pdf.getAuthor(), pdf.getSubject(), pdf.getCreator(), pdf.getProducer()];
}

// Recorded LibreOffice WASM 2.7.2 catalog names: 0 omits PageLayout;
// 1, 2 and 3 select SinglePage, OneColumn and TwoColumnRight respectively.
for (const route of ["command", "file", "buffered"]) {
  for (const range of [undefined, "2,1,2"]) it(`honors PDF PageLayout through ${route}${range ? " with ordered page selection" : ""}`, async () => {
    const options = range ? {PageRange: {type: "string", value: range}} : {};
    const baseline = await convert(route, options);
    assert.equal(baseline.getPageCount(), range ? 3 : 2);
    assert.equal(baseline.catalog.get(PDFName.of("PageLayout")), undefined);
    if (!range) assert.deepEqual(metadata(baseline).slice(0, 3), ["Layout title", "Layout author", "Layout subject"]);
    else {
      const all = pages(await convert(route, {}));
      assert.deepEqual(pages(baseline), [all[1], all[0], all[1]]);
    }
    for (const [value, expected] of [[0, undefined], [1, "/SinglePage"], [2, "/OneColumn"], [3, "/TwoColumnRight"]] as const) {
      for (const input of [value, String(value)]) {
        const pdf = await convert(route, {...options, PageLayout: {type: "long", value: input}});
        assert.equal(pdf.catalog.get(PDFName.of("PageLayout"))?.toString(), expected, `PageLayout=${JSON.stringify(input)}`);
        assert.deepEqual(pages(pdf), pages(baseline));
        assert.deepEqual(metadata(pdf), metadata(baseline));
      }
    }
  });
}
