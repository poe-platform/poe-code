import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, cosDict, cosName, dictGet, dictSet, serializeCosNodeChunks } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { applyPdfFilter } from "./pdf-filter.js";
import reference from "./fixtures/pdf-full-screen/wasm.json" with { type: "json" };

const source = new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url)));
async function convert(route: "command" | "sync", options?: Record<string, unknown>) {
  const args = ["--headless", "--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"];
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
function modes(pdf: PdfDocument) {
  const catalog = pdf.cos.resolveDict(pdf.cos.rootRef)!;
  const preferences = pdf.cos.resolveDict(dictGet(catalog, "ViewerPreferences"));
  return [dictGet(catalog, "PageMode"), preferences && dictGet(preferences, "NonFullScreenPageMode")]
    .map(value => { if (value) assert.equal(value.kind, "name"); return value?.kind === "name" ? "/" + value.decoded : null; });
}
function pages(pdf: PdfDocument) {
  return pdf.getPages().map(page => ({ width: page.width, height: page.height, content: page.getRawContentStream() }));
}
for (const route of ["command", "sync"] as const) {
  for (const sample of reference.cases) it(`matches recorded WASM full-screen ${sample.variant} (${route})`, async () => {
    assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSHA256);
    // FirstPageOnLeft is independently owned; preserve all supported window controls.
    const options: Record<string, unknown> = { ...sample.options };
    delete options.FirstPageOnLeft;
    const pdf = await convert(route, options);
    assert.deepEqual(modes(pdf), [sample.pageMode, sample.returnMode]);
    assert.equal(pdf.pageCount, sample.pages);
    assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), sample.texts.map(text => text.trim()));
    const baseline = await convert(route, { ...options, OpenInFullScreenMode: false });
    assert.deepEqual(pages(pdf), pages(baseline));
    assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
  });
  it(`keeps ordinary view by default and preserves opening layout and zoom (${route})`, async () => {
    assert.deepEqual(modes(await convert(route)), [null, null]);
    assert.equal(modes(await convert(route, {}))[1], null);
    for (const [view, layout] of [[0, 0], [1, 1], [2, 2], [0, 3]]) {
      const options = { InitialView: { type: "long", value: String(view) }, PageLayout: { type: "long", value: String(layout) }, InitialPage: 2, Magnification: 4, Zoom: 125 };
      const baseline = await convert(route, options);
      assert.deepEqual(modes(baseline), [[null, "/UseOutlines", "/UseThumbs"][view!], null]);
      const pdf = await convert(route, { ...options, OpenInFullScreenMode: true });
      assert.deepEqual(modes(pdf), ["/FullScreen", ["/UseNone", "/UseOutlines", "/UseThumbs"][view!]]);
      for (const key of ["PageLayout", "OpenAction"])
        assert.deepEqual([...serializeCosNodeChunks(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, key) ?? { kind: "null" })], [...serializeCosNodeChunks(dictGet(baseline.cos.resolveDict(baseline.cos.rootRef)!, key) ?? { kind: "null" })]);
      assert.deepEqual(pages(pdf), pages(baseline));
      assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
    }
  });
}
it("removes stale buffered full-screen return mode while preserving unrelated preferences", () => {
  const doc = PdfDocument.create(); doc.addPage();
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "ViewerPreferences", cosDict({
    NonFullScreenPageMode: cosName("UseThumbs"), PickTrayByPDFSize: { kind: "boolean", value: true }
  }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "PageMode", cosName("FullScreen"));
  const input = doc.save();
  assert.deepEqual(modes(PdfDocument.load(applyPdfFilter(input))), [null, null]);
  for (const value of [undefined, true, false, "true", "false"]) {
    const pdf = PdfDocument.load(applyPdfFilter(input, JSON.stringify({ InitialView: 1, OpenInFullScreenMode: value })));
    assert.deepEqual(modes(pdf), value === true || value === "true" ? ["/FullScreen", "/UseOutlines"] : ["/UseOutlines", null]);
    const preferences = pdf.cos.resolveDict(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, "ViewerPreferences"))!;
    const preserved = dictGet(preferences, "PickTrayByPDFSize");
    assert.ok(preserved?.kind === "boolean" && preserved.value);
    assert.deepEqual(pages(pdf), pages(doc));
  }
});
it("keeps existing output and source on a full-screen export budget failure", async () => {
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"OpenInFullScreenMode":true}', "/input.docx"], {
      filesystem: fs, limits: { maxOutputBytes: 1 }, stdout: { async write() {} }, stderr: { async write() {} }
    }), RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
