import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

async function convert(input: Uint8Array, range?: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

it("evaluates the supplied ODT total-page field instead of its stale cache", async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-body-pagecount.odt", import.meta.url))));
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.extractText().trim(), "Total: 1");
});

for (const range of [undefined, "2"]) it(`evaluates total document pages before export selection (${range ?? "all"})`, async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text><text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p><text:p text:style-name="Break">Total:<text:page-count/> Literal:99</text:p></office:text></office:body></office:document-content>`)});
  const pdf = await convert(input, range);
  assert.equal(pdf.pageCount, range ? 1 : 2);
  for (const page of pdf.extractPages()) assert.equal(page.blocks.flatMap(block => block.lines.map(line => line.text)).join("\n"), "Total:2 Literal:99");
});

it("updates fields after automatic pagination grows to a two-digit total", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:text="text"><office:body><office:text>${Array.from({length: 30}, () => '<text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p>').join("")}</office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode('<office:document-styles xmlns:office="office" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles><style:page-layout style:name="Small"><style:page-layout-properties fo:page-width="300pt" fo:page-height="80pt" fo:margin="20pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Small"/></office:master-styles></office:document-styles>')
  });
  const pdf = await convert(input);
  assert.ok(pdf.pageCount >= 10, `Expected a two-digit total, got ${pdf.pageCount} pages`);
  for (const page of pdf.extractPages()) for (const block of page.blocks) for (const line of block.lines)
    assert.equal(line.text, `Total:${pdf.pageCount} Literal:99`);
});
