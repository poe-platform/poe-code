import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

// The recorded geometry matrix lives in odt-header-occupied.test.ts. These
// boundary controls ensure authored minimums use the existing atomic failure path.
for (const minimum of [48, 768]) it(`bounds a ${minimum}pt ODT header minimum before replacing PDF output`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>Body marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="54pt" fo:margin-bottom="54pt" fo:margin-left="54pt" fo:margin-right="54pt"/><style:header-style><style:header-footer-properties style:min-height="${minimum}pt"/></style:header-style></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"><style:header><text:p>Header marker</text:p></style:header></style:master-page></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (minimum === 768) {
      assert.equal(result.exitCode, 1);
      assert.ok(diagnostic.includes("no usable body area"), diagnostic);
      assert.deepEqual(output, previous);
    } else {
      assert.equal(result.exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Header markerBody marker");
    }
  } finally {await fs.destroy();}
});
