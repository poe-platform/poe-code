import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, file: boolean, range?: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
}

for (const file of [false, true]) {
  it(`resolves the attached ODT footer field on each document page (${file ? "file" : "command"})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-footer-page.odt", import.meta.url)));
    const pdf = await convert(input, file);
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < 2; index++) {
      const text = pdf.getPage(index).extractText();
      assert.ok(text.includes(index ? "Second page" : "First page"), text);
      assert.ok(text.includes(`Page: ${index + 1}`), text);
      assert.ok(!text.includes("99"), text);
    }
    const selected = await convert(input, file, "2");
    assert.equal(selected.pageCount, 1);
    assert.ok(selected.extractText().includes("Second page"));
    assert.ok(selected.extractText().includes("Page: 2"));
    assert.ok(!selected.extractText().includes("99"));
  });

  for (const field of ['<text:page-number text:select-page="current">99</text:page-number>', '<text:page-number/>']) {
    it(`resolves a one-page footer with ${field} and preserves surrounding text (${file ? "file" : "command"})`, async () => {
      const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
      const encode = (text: string) => new TextEncoder().encode(text);
      const input = createStoredZipArchive({
        "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>Only page</text:p></office:text></office:body></office:document-content>`),
        "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"><style:footer><text:p>Page: <text:span>${field}</text:span> Literal:99</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
      });
      const pdf = await convert(input, file);
      assert.equal(pdf.pageCount, 1);
      assert.ok(pdf.extractText().includes("Only page"));
      assert.ok(pdf.extractText().includes("Page: 1 Literal:99"), pdf.extractText());
    });
  }
}
