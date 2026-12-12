import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

const archival = 'pdf:impress_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"2"}}';

// Recorded LibreOffice WASM (@matbee/libreoffice-converter 2.7.2) results:
// ordinary PDF and PDF/A-2 keep this title; absent and empty titles stay empty.
for (const route of ["command", "file"]) for (const filter of ["pdf", archival]) {
  it(`preserves ODP titles independently of filenames (${route}, ${filter === "pdf" ? "PDF" : "PDF/A-2"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    let control: PdfDocument | undefined;
    try {
      for (const variant of ["absent", "empty", "unicode"]) {
        const basename = `slide-title-odp-${variant}`;
        const input = new Uint8Array(await readFile(new URL(`./fixtures/pdf-title/${basename}.odp`, import.meta.url)));
        const expected = variant === "unicode" ? "Quarterly résumé — α & β" : "";
        for (const name of [basename, "renamed-presentation"]) {
          await writeFuseFile(fs, `/${name}.odp`, input);
          const args = ["--headless", "--convert-to", filter, "--outdir", "/output", `/${name}.odp`];
          const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
          const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
            : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
              signal: new AbortController().signal, stdin: toByteSource(""), ...io});
          assert.equal(result.exitCode, 0);
          assert.deepEqual(await readFuseFile(fs, `/${name}.odp`), input);
          const bytes = await readFuseFile(fs, `/output/${name}.pdf`);
          const pdf = await PDFDocument.load(bytes), parsed = PdfDocument.load(bytes);
          assert.equal(pdf.getTitle() ?? "", expected, `${variant}, ${name}`);
          assert.equal(parsed.getMetadata().title ?? "", expected);
          if (filter === archival) {
            const metadata = pdf.catalog.lookup(PDFName.of("Metadata"));
            assert.ok(metadata instanceof PDFRawStream);
            const xmp = new TextDecoder().decode(decodePDFRawStream(metadata).decode());
            assert.ok(xmp.includes("<pdfaid:part>2</pdfaid:part>"));
            if (expected) assert.ok(xmp.includes(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${expected.replaceAll("&", "&amp;")}</rdf:li></rdf:Alt></dc:title>`));
            else assert.ok(!xmp.includes("<dc:title>") || xmp.includes('<dc:title><rdf:Alt><rdf:li xml:lang="x-default"></rdf:li></rdf:Alt></dc:title>'));
          }
          assert.equal(parsed.extractText().trim(), "SLIDE 1 marker");
          assert.deepEqual(parsed.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
          const display = parsed.getPage(0).evaluateDisplayList();
          assert.equal(display.paths.length, 1);
          assert.equal(display.paths[0]!.fillAlpha, 0.5);
          assert.deepEqual(display.paths[0]!.fillColor, {r: 1, g: 0, b: 0});
          assert.deepEqual(display.paths[0]!.segments, [{kind: "rect", x: 72, y: 396, width: 144, height: 72}]);
          control ??= parsed;
          assert.deepEqual(display, control.getPage(0).evaluateDisplayList());
          assert.deepEqual({...parsed.getMetadata(), title: undefined}, {...control.getMetadata(), title: undefined});
        }
      }
    } finally {await fs.destroy();}
  });
}

for (const failure of ["storage", "cancellation", "output limit"]) it(`keeps ODP title export bounded and atomic on ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/pdf-title/slide-title-odp-unicode.odp", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odp", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let injected = false, largest = 0, diagnostic = "";
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      largest = Math.max(largest, bytes.length);
      if (new TextDecoder().decode(bytes).includes("<pdfaid:part>2</pdfaid:part>")) {
        injected = true;
        if (failure === "storage") throw new Error("title storage failed");
        if (failure === "cancellation") controller.abort();
      }
      await write.call(this, position, bytes);
    });
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", archival, "/input.odp"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "storage") {
      assert.equal((await run()).exitCode, 1);
      assert.ok(diagnostic.includes("title storage failed"));
    } else await assert.rejects(run, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(injected);
    assert.ok(largest > 0 && largest <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
  } finally {await fs.destroy();}
});
