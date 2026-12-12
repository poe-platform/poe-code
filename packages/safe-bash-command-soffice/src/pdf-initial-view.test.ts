import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDocument, PDFName } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

// Recorded LibreOffice WASM 24.8.8.0.0 PDFs from @matbee/libreoffice-converter 2.7.2.
for (const [value, view] of ["default", "outlines", "thumbnails"].entries()) {
  it(`InitialView=${value} matches the WASM ${view} catalog`, async () => {
    const fixture = (name: string) => readFile(new URL(`./fixtures/pdf-initial-view/${name}`, import.meta.url));
    const input = new Uint8Array(await fixture("basic.docx"));
    const reference = await PDFDocument.load(await fixture(`${view}.pdf`));
    const expected = reference.catalog.get(PDFName.of("PageMode"))?.toString();
    assert.equal(expected, [undefined, "/UseOutlines", "/UseThumbs"][value]);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/basic.docx", input);
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({InitialView: {type: "long", value}})}`, "--outdir", "/output", "/basic.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      const actual = await PDFDocument.load(await readFuseFile(fs, "/output/basic.pdf"));
      assert.equal(actual.catalog.get(PDFName.of("PageMode"))?.toString(), expected);
      assert.deepEqual(await readFuseFile(fs, "/basic.docx"), input);
    } finally {
      await fs.destroy();
    }
  });
}
