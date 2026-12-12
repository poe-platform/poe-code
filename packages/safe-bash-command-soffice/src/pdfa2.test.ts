import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

for (const part of [2, 3]) for (const route of ["command", "file"] as const) for (const name of [
  "odt-metadata-next-unicode.odt", "docx-metadata-next-unicode.docx", "odp-shape-rectangle-half-opacity.odp"
]) it(`preserves PDF/A-${part} text, metadata and transparency for ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/pdfa2/${name}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/${name}`, input);
    const outputs = [];
    for (const value of [undefined, part, String(part)]) {
      const options = value === undefined ? {} : {SelectPdfVersion: {type: "long", value}, EncryptFile: true, DocumentOpenPassword: "ignored"};
      const args = ["--headless", "--convert-to", `pdf:${name.endsWith("odp") ? "impress" : "writer"}_pdf_Export:${JSON.stringify(options)}`, "--outdir", "/output", `/${name}`];
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, `/${name}`), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [name, "output"]);
      const bytes = await readFuseFile(fs, `/output/${name.slice(0, name.lastIndexOf("."))}.pdf`);
      const parsed = PdfDocument.load(bytes), pdf = await PDFDocument.load(bytes);
      outputs.push(parsed);
      if (value === undefined) continue;
      assert.equal(new TextDecoder().decode(bytes.subarray(0, 8)), "%PDF-1.7");
      const metadata = pdf.catalog.lookup(PDFName.of("Metadata"));
      assert.ok(metadata instanceof PDFRawStream);
      const xmp = new TextDecoder().decode(decodePDFRawStream(metadata).decode());
      assert.ok(xmp.includes(`<pdfaid:part>${part}</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>`));
      for (const value of Object.values(parsed.getMetadata())) if (value) {
        assert.ok(xmp.includes(value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")), value);
      }
      const intent = pdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
      assert.equal(intent.lookup(PDFName.of("S"), PDFName).decodeText(), "GTS_PDFA1");
      assert.ok(intent.lookup(PDFName.of("DestOutputProfile")) instanceof PDFRawStream);
      assert.equal(pdf.context.trailerInfo.Encrypt, undefined);
      assert.ok(pdf.catalog.has(PDFName.of("StructTreeRoot")));
      assert.equal(parsed.extractText(), outputs[0]!.extractText());
      assert.deepEqual(parsed.getPages().map(page => page.getMediaBox()), outputs[0]!.getPages().map(page => page.getMediaBox()));
      assert.deepEqual(parsed.getPage(0).renderToPng(), outputs[0]!.getPage(0).renderToPng());
      if (name.endsWith("odp")) {
        const display = parsed.getPage(0).evaluateDisplayList();
        assert.equal(display.images.length, 0, "transparency must stay vector rather than flatten to a bitmap");
        assert.equal(display.paths.length, 1);
        assert.deepEqual(display.paths[0]!.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
      }
    }
  } finally {await fs.destroy();}
});

for (const part of [2, 3]) for (const failure of ["storage", "cancellation", "output limit"] as const)
it(`preserves source and previous output on PDF/A-${part} ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdfa2/odt-metadata-next-unicode.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let injected = false, largest = 0, stderr = "";
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      largest = Math.max(largest, bytes.length);
      if (new TextDecoder().decode(bytes).includes(`<pdfaid:part>${part}</pdfaid:part>`)) {
        injected = true;
        if (failure === "storage") throw new Error("archival storage failed");
        if (failure === "cancellation") controller.abort();
      }
      await write.call(this, position, bytes);
    });
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", `pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"${part}"}}`, "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "storage") {
      assert.equal((await run()).exitCode, 1);
      assert.ok(stderr.includes("archival storage failed"));
    } else await assert.rejects(run, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.ok(largest <= 16384, `largest storage write: ${largest}`);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
