import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, cosDict, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { applyPdfFilter } from "./pdf-filter.js";
import reference from "./fixtures/pdf-hide-toolbar/wasm.json" with { type: "json" };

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
  for (const sample of reference.cases) it(`matches recorded WASM HideViewerToolbar ${sample.variant} (${route})`, async () => {
    assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSHA256);
    const pdf = await convert(route, sample.options);
    assert.deepEqual(preference(pdf, "HideToolbar"), sample.hideToolbar ? true : undefined);
    assert.deepEqual(preference(pdf, "DisplayDocTitle"), true);
    assert.equal(pdf.pageCount, sample.pages);
    assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), sample.texts.map(text => text.trim()));
    // Match tagging defaults so only the viewer preference can differ.
    const baseline = await convert(route, Object.keys(sample.options).length ? { UseTaggedPDF: false } : {});
    assert.deepEqual(pages(pdf), pages(baseline));
    assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
  });
  it(`omits HideToolbar without FilterData (${route})`, async () => {
    assert.equal(preference(await convert(route), "HideToolbar"), undefined);
  });
}
it("accepts boolean values through the file API independently of the title preference", async () => {
  for (const value of [true, false]) {
    const pdf = await convert("file", { HideViewerToolbar: { type: "boolean", value }, DisplayPDFDocumentTitle: false });
    assert.deepEqual(preference(pdf, "HideToolbar"), value ? true : undefined);
    assert.equal(preference(pdf, "DisplayDocTitle"), undefined);
    assert.equal(pdf.getMetadata().title, "Range title");
  }
});
it("hides the toolbar for an untitled document", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-display-title/untitled.docx", import.meta.url)));
  const pdf = await convert("command", { HideViewerToolbar: true }, input);
  assert.deepEqual(preference(pdf, "HideToolbar"), true);
  assert.equal(preference(pdf, "DisplayDocTitle"), undefined);
});
it("updates buffered toolbar preferences without changing other preferences, metadata or page content", () => {
  const doc = PdfDocument.create();
  doc.addPage();
  doc.setTitle("Authored title");
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "ViewerPreferences", cosDict({
    HideToolbar: { kind: "boolean", value: true }, PickTrayByPDFSize: { kind: "boolean", value: true }
  }));
  const input = doc.save();
  for (const value of [undefined, true, false, "true", "false"]) {
    const pdf = PdfDocument.load(applyPdfFilter(input, value === undefined ? undefined : JSON.stringify({ HideViewerToolbar: value })));
    assert.deepEqual(preference(pdf, "HideToolbar"), value === true || value === "true" ? true : undefined);
    assert.deepEqual(preference(pdf, "PickTrayByPDFSize"), true);
    assert.deepEqual(pdf.getMetadata(), doc.getMetadata());
    assert.deepEqual(pages(pdf), pages(doc));
  }
});
it("preserves existing output and cleans temporary storage when toolbar export exceeds its output budget", async () => {
  const fs = createMemoryFuseFileSystem();
  const saved = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"HideViewerToolbar":true}', "/input.docx"], {
      filesystem: fs, limits: { maxOutputBytes: 1 }, stdout: { async write() {} }, stderr: { async write() {} }
    }), RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
