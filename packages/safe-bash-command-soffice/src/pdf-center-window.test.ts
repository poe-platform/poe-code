import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, cosDict, dictGet, dictSet, serializeCosNodeChunks } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { applyPdfFilter } from "./pdf-filter.js";
import reference from "./fixtures/pdf-center-window/wasm.json" with { type: "json" };

const source = new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url)));
async function convert(route: "command" | "sync", options?: Record<string, unknown>) {
  const args = ["--headless", "--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"];
  if (route === "sync") {
    const files = new Map([["/input.docx", source.slice()]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), source);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function preference(pdf: PdfDocument, key: string) {
  const preferences = pdf.cos.resolveDict(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, "ViewerPreferences"));
  const value = preferences && dictGet(preferences, key);
  if (value) assert.equal(value.kind, "boolean");
  return value?.kind === "boolean" ? value.value : undefined;
}
function pages(pdf: PdfDocument) {
  return pdf.getPages().map(page => ({ width: page.width, height: page.height, content: page.getRawContentStream() }));
}

for (const route of ["command", "sync"] as const) {
  for (const sample of reference.cases) it(`matches recorded WASM CenterWindow ${sample.variant} (${route})`, async () => {
    assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSHA256);
    // The combined recording also includes separately owned window/fullscreen
    // options. Exercise its currently supported controls through the public API.
    const { CenterWindow, ResizeWindowToInitialPage, HideViewerWindowControls, HideViewerMenubar, PageLayout, InitialView } = sample.options;
    const options = sample.variant.startsWith("combined")
      ? { CenterWindow, ResizeWindowToInitialPage, HideViewerWindowControls, HideViewerMenubar, PageLayout, InitialView } : sample.options;
    const pdf = await convert(route, options);
    assert.deepEqual(preference(pdf, "CenterWindow"), sample.centerWindow ? true : undefined);
    assert.equal(pdf.pageCount, sample.pages);
    assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), sample.texts.map(text => text.trim()));
    const baseline = await convert(route, Object.keys(options).length ? { UseTaggedPDF: false } : {});
    assert.deepEqual(pages(pdf), pages(baseline));
    assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
  });
  it(`omits window centering preference by default and keeps fitting and window controls independent (${route})`, async () => {
    assert.equal(preference(await convert(route), "CenterWindow"), undefined);
    for (const controls of [true, false]) for (const bars of [true, false]) {
      const pdf = await convert(route, { CenterWindow: controls, ResizeWindowToInitialPage: bars, HideViewerMenubar: bars, HideViewerToolbar: bars, HideViewerWindowControls: bars });
      for (const [key, enabled] of [["CenterWindow", controls], ["FitWindow", bars], ["HideMenubar", bars], ["HideToolbar", bars], ["HideWindowUI", bars]] as const)
        assert.deepEqual(preference(pdf, key), enabled ? true : undefined);
    }
  });
  it(`preserves explicit opening view and layout with window centering (${route})`, async () => {
    for (const [view, layout] of [[0, 0], [1, 1], [2, 2], [0, 3]]) {
      const options = { InitialView: { type: "long", value: String(view) }, PageLayout: { type: "long", value: String(layout) }, InitialPage: 2, Magnification: 4, Zoom: 125 };
      const baseline = await convert(route, options);
      const pdf = await convert(route, { ...options, CenterWindow: true });
      for (const key of ["PageMode", "PageLayout", "OpenAction"])
        assert.deepEqual([...serializeCosNodeChunks(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, key) ?? { kind: "null" })], [...serializeCosNodeChunks(dictGet(baseline.cos.resolveDict(baseline.cos.rootRef)!, key) ?? { kind: "null" })]);
      assert.deepEqual(pages(pdf), pages(baseline));
      assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
    }
  });
}
it("sets or removes buffered window centering preferences without changing unrelated preferences or content", () => {
  const doc = PdfDocument.create();
  doc.addPage();
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "ViewerPreferences", cosDict({
    CenterWindow: { kind: "boolean", value: true }, PickTrayByPDFSize: { kind: "boolean", value: true }
  }));
  const input = doc.save();
  for (const value of [undefined, true, false, "true", "false"]) {
    const pdf = PdfDocument.load(applyPdfFilter(input, value === undefined ? undefined : JSON.stringify({ CenterWindow: value })));
    assert.deepEqual(preference(pdf, "CenterWindow"), value === true || value === "true" ? true : undefined);
    assert.deepEqual(preference(pdf, "PickTrayByPDFSize"), true);
    assert.deepEqual(pages(pdf), pages(doc));
  }
  for (const sample of reference.cases.filter(sample => sample.variant.startsWith("combined"))) {
    const pdf = PdfDocument.load(applyPdfFilter(input, JSON.stringify(sample.options)));
    assert.deepEqual(preference(pdf, "CenterWindow"), sample.centerWindow ? true : undefined);
  }
});
it("preserves output and source and cleans temporary storage on a window-centering export budget failure", async () => {
  const fs = createMemoryFuseFileSystem();
  const saved = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"CenterWindow":true}', "/input.docx"], {
      filesystem: fs, limits: { maxOutputBytes: 1 }, stdout: { async write() {} }, stderr: { async write() {} }
    }), RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
