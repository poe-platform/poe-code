import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, dictGet, serializeCosNodeChunks } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/pdf-first-page-left.json" with { type: "json" };

const source = new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url)));
async function convert(route: "command" | "sync", options: Record<string, unknown>) {
  const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"];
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
function pages(pdf: PdfDocument) {
  return pdf.getPages().map(page => ({ width: page.width, height: page.height, content: page.getRawContentStream() }));
}
function opening(pdf: PdfDocument) {
  const catalog = pdf.cos.resolveDict(pdf.cos.rootRef)!;
  return ["PageLayout", "PageMode", "OpenAction", "ViewerPreferences"].map(key =>
    [...serializeCosNodeChunks(dictGet(catalog, key) ?? { kind: "null" })]);
}
for (const route of ["command", "sync"] as const) {
  for (const sample of reference.cases) it(`matches recorded WASM FirstPageOnLeft ${sample.variant} (${route})`, async () => {
    assert.equal(createHash("sha256").update(source).digest("hex"), reference.inputSHA256);
    const pdf = await convert(route, sample.options);
    const catalog = pdf.cos.resolveDict(pdf.cos.rootRef)!;
    const layout = dictGet(catalog, "PageLayout");
    if (layout) assert.equal(layout.kind, "name");
    assert.equal(layout?.kind === "name" ? "/" + layout.decoded : null, sample.pageLayout);
    const preferences = pdf.cos.resolveDict(dictGet(catalog, "ViewerPreferences"));
    assert.equal(preferences && dictGet(preferences, "Direction") || null, sample.direction);
    assert.equal(pdf.pageCount, reference.pages);
    assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), reference.texts.map(text => text.trim()));
    const options: Record<string, unknown> = { ...sample.options };
    delete options.FirstPageOnLeft;
    const baseline = await convert(route, options);
    assert.deepEqual(opening(pdf), opening(baseline));
    assert.deepEqual(pages(pdf), pages(baseline));
    assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
  });
  it(`preserves explicit view, page selection and zoom with FirstPageOnLeft (${route})`, async () => {
    for (const view of [0, 1, 2]) {
      const options = { InitialView: view, PageLayout: 3, PageRange: "3,1", InitialPage: 2, Magnification: 4, Zoom: 125 };
      const baseline = await convert(route, options);
      for (const FirstPageOnLeft of [true, false]) {
        const pdf = await convert(route, { ...options, FirstPageOnLeft });
        assert.deepEqual(opening(pdf), opening(baseline));
        assert.deepEqual(pages(pdf), pages(baseline));
        assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
      }
    }
  });
}
it("keeps output and source intact when FirstPageOnLeft export exceeds its budget", async () => {
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.pdf", saved);
    await assert.rejects(() => runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"FirstPageOnLeft":true,"PageLayout":3}', "/input.docx"], {
      filesystem: fs, limits: { maxOutputBytes: 1 }, stdout: { async write() {} }, stderr: { async write() {} }
    }), RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
