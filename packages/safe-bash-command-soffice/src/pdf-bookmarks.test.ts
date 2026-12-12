import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const titles = ["First heading", "Second heading"];
const target = "https://example.org/help";
const input = createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${titles.map((title, index) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${index ? "<w:pageBreakBefore/>" : ""}</w:pPr><w:r><w:t>${title}</w:t></w:r></w:p><w:p><w:hyperlink r:id="help"><w:r><w:t>Help link</w:t></w:r></w:hyperlink></w:p>`).join("")}</w:body></w:document>`),
  "word/_rels/document.xml.rels": new TextEncoder().encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="help" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="External"/></Relationships>`)
});
const options = [undefined, true, false, {type: "boolean", value: "true"}, {type: "boolean", value: "false"}];

for (const route of ["sync", "async", "command"] as const)
for (const range of [undefined, "2", "2,1,2"])
for (const option of options)
for (const initialView of [0, 1, 2]) {
  it(`ExportBookmarks=${JSON.stringify(option)} preserves text, links and page selection (${route}, ${range ?? "all"}, InitialView=${initialView})`, async () => {
    const selected = range === "2" ? [1] : range ? [1, 0, 1] : [0, 1];
    const disabled = option === false || typeof option === "object" && option.value === "false";
    const filter = {InitialView: {type: "long", value: initialView}, ...(option === undefined ? {} : {ExportBookmarks: option}), ...(range ? {PageRange: {type: "string", value: range}} : {})};
    const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(filter)}`, "/input.docx"];
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const bytes = route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
      const pdf = PdfDocument.load(bytes), independent = await PDFDocument.load(bytes);
      assert.equal(independent.catalog.get(PDFName.of("PageMode"))?.toString(), [undefined, "/UseOutlines", "/UseThumbs"][initialView]);
      assert.equal(pdf.pageCount, selected.length);
      const texts = pdf.getPages().map(page => page.extractText());
      for (const [index, source] of selected.entries()) {
        assert.ok(texts[index]!.includes(titles[source]!));
        assert.ok(texts[index]!.includes("Help link"));
        assert.ok(!texts[index]!.includes(titles[1 - source]!));
        const annotations = independent.getPage(index).node.Annots()!;
        assert.equal(annotations.size(), 1);
        const action = annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
        assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), target);
      }
      const outline = independent.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
      const entries = [];
      for (let ref = outline?.get(PDFName.of("First")); ref instanceof PDFRef;) {
        const item = independent.context.lookup(ref, PDFDict), destination = item.lookup(PDFName.of("Dest"), PDFArray);
        entries.push({title: item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(), page: independent.getPages().findIndex(page => page.ref === destination.get(0))});
        ref = item.get(PDFName.of("Next"));
      }
      assert.deepEqual(entries, disabled ? [] : titles.flatMap((title, source) => selected.includes(source) ? [{title, page: selected.indexOf(source)}] : []), JSON.stringify(filter));
      if (disabled) assert.equal(outline, undefined);
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
    } finally {
      await fs.destroy();
    }
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`ExportBookmarks=false preserves source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const args = ["--convert-to", 'pdf:writer_pdf_Export:{"ExportBookmarks":{"type":"boolean","value":"false"}}', "/input.docx"];
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {
    await fs.destroy();
  }
});
