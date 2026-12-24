import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from "pdf-lib";
import { PdfDocument, parseContentOperators, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/pdf-bookmark-levels/wasm.json" with { type: "json" };

async function inspect(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes), root = pdf.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  const outlines: {level: number; title: string; page: number; count: number}[] = [], destinations: string[][] = [];
  function visit(parent: PDFDict | undefined, level: number) {
    for (let ref = parent?.get(PDFName.of("First")); ref instanceof PDFRef;) {
      const item = pdf.context.lookup(ref, PDFDict), dest = item.lookup(PDFName.of("Dest"), PDFArray);
      outlines.push({level, title: item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText(),
        page: pdf.getPages().findIndex(page => page.ref === dest.get(0)) + 1,
        count: item.lookupMaybe(PDFName.of("Count"), PDFNumber)?.asNumber() ?? 0});
      destinations.push(dest.asArray().slice(1).map(value => value.toString()));
      visit(item, level + 1);
      ref = item.get(PDFName.of("Next"));
    }
  }
  visit(root, 1);
  const pages = PdfDocument.load(bytes).getPages().map(page => ({
    width: page.width, height: page.height, text: page.extractText(),
    content: [...parseContentOperators(page.getRawContentStream())]
      .filter(({operator}) => !["BDC", "BMC", "EMC"].includes(operator))
      .map(({operator, operands}) => ({operator, operands: operands.map(operand => serializeCosNodeBytes(operand))}))
  }));
  return {outlines, destinations, pages, rootCount: root?.lookupMaybe(PDFName.of("Count"), PDFNumber)?.asNumber() ?? null,
    mode: pdf.catalog.get(PDFName.of("PageMode"))?.toString()};
}

for (const route of ["command", "sync"] as const) for (const kind of ["docx", "odt"]) {
  it(`matches recorded WASM bookmark expansion without changing pages or destinations (${route}, ${kind})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-bookmark-levels/nested.${kind}`, import.meta.url)));
    const source = `/nested.${kind}`, fs = createMemoryFuseFileSystem(), files = new Map([[source, input.slice()]]);
    const command = createSofficeCommand();
    let baseline: Awaited<ReturnType<typeof inspect>> | undefined;
    try {
      await writeFuseFile(fs, source, input);
      for (const sample of reference.cases.filter(sample => sample.document === kind)) {
        assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
        const args = ["--headless", "--convert-to", sample.convertFormat, source];
        let diagnostic = "";
        const result = route === "sync" ? runSofficeCliSync(args, files) : await command.execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
        });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
        const actual = await inspect(route === "sync" ? files.get("/nested.pdf")! : await readFuseFile(fs, "/nested.pdf"));
        baseline ??= actual;
        assert.deepEqual(actual.outlines, sample.counts.map((count, index) => ({...reference.outlines[index], count})), sample.variant);
        assert.equal(actual.rootCount, sample.rootCount, sample.variant);
        assert.equal(actual.mode, ["empty", "sidebar-level1"].includes(sample.variant) ? "/UseOutlines" : undefined);
        assert.deepEqual(actual.pages, baseline.pages, sample.variant);
        if (actual.outlines.length) assert.deepEqual(actual.destinations, baseline.destinations, sample.variant);
        assert.deepEqual(route === "sync" ? files.get(source) : await readFuseFile(fs, source), input);
      }
      if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [source.slice(1), "nested.pdf"].sort());
    } finally { await fs.destroy(); }
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`bookmark expansion preserves source and existing output on ${failure}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-bookmark-levels/nested.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/nested.docx", input);
    await writeFuseFile(fs, "/nested.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", 'pdf:writer_pdf_Export:{"OpenBookmarkLevels":2}', "/nested.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/nested.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/nested.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["nested.docx", "nested.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync", "async"] as const) it(`uses emitted depth after skipped heading levels and page selection (${route})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    [[1, "Parent"], [3, "Child"], [9, "Leaf"]].map(([level, title]) => `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr><w:r><w:t>${title}</w:t></w:r></w:p>`).join("") +
    '</w:body></w:document>')});
  const fs = createMemoryFuseFileSystem(), files = new Map([["/nested.docx", input]]);
  const args = ["--convert-to", 'pdf:writer_pdf_Export:{"OpenBookmarkLevels":2,"PageRange":"1,1","InitialView":2}', "/nested.docx"];
  try {
    await writeFuseFile(fs, "/nested.docx", input);
    let diagnostic = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "libreoffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const actual = await inspect(route === "command" ? await readFuseFile(fs, "/nested.pdf") : files.get("/nested.pdf")!);
    assert.deepEqual(actual.outlines, [
      {level: 1, title: "Parent", page: 1, count: 1},
      {level: 2, title: "Child", page: 1, count: -1},
      {level: 3, title: "Leaf", page: 1, count: 0}
    ]);
    assert.equal(actual.rootCount, 2);
    assert.equal(actual.mode, "/UseThumbs");
    assert.equal(actual.pages.length, 2);
    assert.deepEqual(actual.pages[0], actual.pages[1]);
  } finally { await fs.destroy(); }
});
