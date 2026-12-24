import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, cosDict, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { applyPdfFilter } from "./pdf-filter.js";
import reference from "./fixtures/pdf-hide-menubar/wasm.json" with { type: "json" };

const source = new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url)));
async function convert(route: "command" | "sync" | "file", options?: Record<string, unknown>, input = source) {
  const args = ["--headless", "--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"];
  if (route === "sync") {
    const files = new Map([["/input.docx", input.slice()]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } } };
    const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...io }) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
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
  for (const sample of reference.cases) it(`matches recorded WASM HideViewerMenubar ${sample.variant} (${route})`, async () => {
    assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSHA256);
    const pdf = await convert(route, sample.options);
    assert.deepEqual(preference(pdf, "HideMenubar"), sample.hideMenubar ? true : undefined);
    assert.deepEqual(preference(pdf, "DisplayDocTitle"), true);
    assert.equal(pdf.pageCount, sample.pages);
    assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), sample.texts.map(text => text.trim()));
    // Match tagging defaults so only the viewer preference can differ.
    const baseline = await convert(route, Object.keys(sample.options).length ? { UseTaggedPDF: false } : {});
    assert.deepEqual(pages(pdf), pages(baseline));
    assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
  });
  it(`omits HideMenubar without FilterData (${route})`, async () => {
    assert.equal(preference(await convert(route), "HideMenubar"), undefined);
  });
}
it("accepts boolean values through the file API independently of the title preference", async () => {
  for (const value of [true, false]) {
    const pdf = await convert("file", { HideViewerMenubar: { type: "boolean", value }, DisplayPDFDocumentTitle: false });
    assert.deepEqual(preference(pdf, "HideMenubar"), value ? true : undefined);
    assert.equal(preference(pdf, "DisplayDocTitle"), undefined);
    assert.equal(pdf.getMetadata().title, "Range title");
  }
});
it("hides the menubar for an untitled document", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-display-title/untitled.docx", import.meta.url)));
  const pdf = await convert("command", { HideViewerMenubar: true }, input);
  assert.deepEqual(preference(pdf, "HideMenubar"), true);
  assert.equal(preference(pdf, "DisplayDocTitle"), undefined);
});
it("updates buffered menubar preferences without changing other preferences, metadata or page content", () => {
  const doc = PdfDocument.create();
  doc.addPage();
  doc.setTitle("Authored title");
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "ViewerPreferences", cosDict({
    HideMenubar: { kind: "boolean", value: true }, PickTrayByPDFSize: { kind: "boolean", value: true }
  }));
  const input = doc.save();
  for (const value of [undefined, true, false, "true", "false"]) {
    const pdf = PdfDocument.load(applyPdfFilter(input, value === undefined ? undefined : JSON.stringify({ HideViewerMenubar: value })));
    assert.deepEqual(preference(pdf, "HideMenubar"), value === true || value === "true" ? true : undefined);
    assert.deepEqual(preference(pdf, "PickTrayByPDFSize"), true);
    assert.deepEqual(pdf.getMetadata(), doc.getMetadata());
    assert.deepEqual(pages(pdf), pages(doc));
  }
});
it("preserves existing output and cleans temporary storage when menubar export exceeds its output budget", async () => {
  const fs = createMemoryFuseFileSystem();
  const saved = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"HideViewerMenubar":true}', "/input.docx"], {
      filesystem: fs, limits: { maxOutputBytes: 1 }, stdout: { async write() {} }, stderr: { async write() {} }
    }), RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const) {
  it(`keeps menubar, toolbar and window-control preferences independent (${route})`, async () => {
    for (const menubar of [true, false]) for (const toolbar of [true, false]) {
      const pdf = await convert(route, { HideViewerMenubar: menubar, HideViewerToolbar: toolbar });
      assert.equal(preference(pdf, "HideMenubar"), menubar ? true : undefined);
      assert.equal(preference(pdf, "HideToolbar"), toolbar ? true : undefined);
      assert.equal(preference(pdf, "HideWindowUI"), undefined);
    }
  });
  it(`preserves explicit opening view and layout with a hidden menubar (${route})`, async () => {
    for (const [view, layout] of [[0, 0], [1, 1], [2, 2], [0, 3]]) {
      const options = { InitialView: { type: "long", value: String(view) }, PageLayout: { type: "long", value: String(layout) } };
      const baseline = await convert(route, options);
      const pdf = await convert(route, { ...options, HideViewerMenubar: true });
      assert.equal(preference(pdf, "HideMenubar"), true);
      for (const key of ["PageMode", "PageLayout"])
        assert.deepEqual(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, key), dictGet(baseline.cos.resolveDict(baseline.cos.rootRef)!, key));
      assert.deepEqual(pages(pdf), pages(baseline));
      assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
    }
  });
}
