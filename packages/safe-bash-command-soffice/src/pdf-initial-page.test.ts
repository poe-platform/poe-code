import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/pdf-initial-page/wasm.json" with { type: "json" };

const source = new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url)));
async function convert(route: "sync" | "command" | "file", options?: Record<string, unknown>) {
  const args = ["--headless", "--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify({ UseTaggedPDF: false, ...options })}`, "/input.docx"];
  if (route === "sync") {
    const files = new Map([["/input.docx", source.slice()]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), source);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } } };
    const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...io }) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function opening(pdf: PdfDocument) {
  return pdf.cos.resolveArray(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, "OpenAction"))?.items;
}
function pages(pdf: PdfDocument) {
  return pdf.getPages().map(page => ({ width: page.width, height: page.height, content: page.getRawContentStream() }));
}

for (const route of ["sync", "command"] as const) it(`matches recorded WASM InitialPage destinations in exported page order (${route})`, async () => {
  for (const sample of reference.cases) {
    const pdf = await convert(route, sample.options);
    const baseline = await convert(route, sample.options.PageRange ? { PageRange: sample.options.PageRange } : {});
    assert.equal(pdf.pageCount, sample.pages, sample.variant);
    assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), sample.texts.map(text => text.trim()), sample.variant);
    assert.deepEqual(pages(pdf), pages(baseline), sample.variant);
    assert.equal(pdf.extractText(), baseline.extractText());
    const destination = opening(pdf);
    if (sample.openingPage === null) assert.equal(destination, undefined, sample.variant);
    else {
      assert.equal(destination?.[0]?.kind === "ref" ? destination[0].objectNumber : undefined, pdf.getPage(sample.openingPage - 1).ref.objectNumber, sample.variant);
      assert.deepEqual(destination?.slice(1).map(node => node.kind === "name" ? node.decoded : node.kind === "number" ? node.value : node.kind), ["XYZ", "null", "null", 0]);
    }
  }
});

for (const route of ["sync", "command"] as const) it(`preserves magnification on the selected output page (${route})`, async () => {
  for (const [mode, kind] of [[1, "Fit"], [2, "FitH"], [3, "FitBH"], [4, "XYZ"]] as const) {
    const pdf = await convert(route, { PageRange: "3,1", InitialPage: 2, Magnification: mode, Zoom: 150 });
    const destination = opening(pdf)!;
    assert.equal(destination[0]?.kind === "ref" ? destination[0].objectNumber : undefined, pdf.getPage(1).ref.objectNumber);
    assert.equal(destination[1]?.kind === "name" ? destination[1].decoded : undefined, kind);
    assert.deepEqual(destination.slice(2).map(node => node.kind === "number" ? node.value : node.kind), mode === 1 ? [] : mode === 4 ? ["null", "null", 1.5] : [Math.trunc(pdf.getPage(1).height * 1000) / 1000]);
  }
  const invalid = await convert(route, { PageRange: "3,1", InitialPage: 3, Magnification: 4, Zoom: 150 });
  assert.equal(opening(invalid), undefined);
});

it("honors InitialPage through the file API", async () => {
  const pdf = await convert("file", { InitialPage: { type: "long", value: "2" } });
  const target = opening(pdf)?.[0];
  assert.equal(target?.kind === "ref" ? target.objectNumber : undefined, pdf.getPage(1).ref.objectNumber);
});

for (const route of ["sync", "command"] as const) it(`opens page one by default without filter options (${route})`, async () => {
  const pdf = await convert(route);
  const target = opening(pdf)?.[0];
  assert.equal(target?.kind === "ref" ? target.objectNumber : undefined, pdf.getPage(0).ref.objectNumber);
});
