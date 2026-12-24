import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";
import { applyPdfFilter } from "./pdf-filter.js";
import reference from "./fixtures/pdf-display-title/wasm.json" with { type: "json" };

async function convert(route: "command" | "file", source: Uint8Array, options?: Record<string, unknown>) {
  const args = ["--headless", "--convert-to", options === undefined ? "pdf" : `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"];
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
function displayTitle(pdf: PdfDocument) {
  const preferences = pdf.cos.resolveDict(dictGet(pdf.cos.resolveDict(pdf.cos.rootRef)!, "ViewerPreferences"));
  const value = preferences && dictGet(preferences, "DisplayDocTitle");
  if (value) assert.equal(value.kind, "boolean");
  return value?.kind === "boolean" ? value.value : undefined;
}
function pages(pdf: PdfDocument) {
  return pdf.getPages().map(page => ({ width: page.width, height: page.height, content: page.getRawContentStream() }));
}

for (const sample of reference.cases) it(`matches recorded WASM ${sample.variant} (command)`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/pdf-display-title/${sample.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSHA256);
  const pdf = await convert("command", source, sample.options);
  assert.deepEqual(displayTitle(pdf), sample.displayDocTitle ? true : undefined);
  assert.equal(pdf.getMetadata().title ?? "", sample.title);
  assert.equal(pdf.pageCount, sample.pages);
  assert.deepEqual(pdf.getPages().map(page => page.extractText().trim()), sample.texts.map(text => text.trim()));
  // Keep tagging identical while comparing only the viewer preference.
  const baseline = await convert("command", source, Object.keys(sample.options).length ? { UseTaggedPDF: false } : {});
  assert.deepEqual(pages(pdf), pages(baseline));
  assert.deepEqual(pdf.getMetadata(), baseline.getMetadata());
});
it(`defaults to displaying an authored title without FilterData (command)`, async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url)));
  assert.deepEqual(displayTitle(await convert("command", source)), true);
});
it("accepts boolean FilterData values through the file API", async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/pdf-initial-page/input.docx", import.meta.url)));
  for (const value of [true, false]) {
    const pdf = await convert("file", source, { DisplayPDFDocumentTitle: { type: "boolean", value } });
    assert.deepEqual(displayTitle(pdf), value ? true : undefined);
  }
});

it("applies title preferences in the buffered writer without changing metadata or page content", () => {
  for (const title of [undefined, "", "Range title"]) {
    const doc = PdfDocument.create();
    doc.addPage();
    if (title !== undefined) doc.setTitle(title);
    const source = doc.save();
    for (const value of [undefined, true, false, "true", "false"]) {
      const pdf = PdfDocument.load(applyPdfFilter(source, value === undefined ? undefined : JSON.stringify({ DisplayPDFDocumentTitle: value })));
      assert.deepEqual(displayTitle(pdf), title && value !== false && value !== "false" ? true : undefined);
      assert.deepEqual(pdf.getMetadata(), doc.getMetadata());
      assert.deepEqual(pages(pdf), pages(doc));
    }
  }
});
