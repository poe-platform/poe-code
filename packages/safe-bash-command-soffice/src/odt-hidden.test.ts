import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(body: string | Uint8Array, file = false) {
  const input = typeof body !== "string" ? body : createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Hidden" style:family="text"><style:text-properties text:display="none"/></style:style><style:style style:name="Child" style:family="text" style:parent-style-name="Hidden"/><style:style style:name="Visible" style:family="text"><style:text-properties text:display="true"/></style:style><style:style style:name="HiddenP" style:family="paragraph"><style:text-properties text:display="none"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = file ? await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName}));
  } finally {await fs.destroy();}
}

it("omits the recorded hidden span with exactly the plain control geometry", async () => {
  const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-hidden/${name}.odt`, import.meta.url))));
  assert.deepEqual(await load("hidden"), await load("plain"));
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-hidden/hidden.odt", import.meta.url)));
  assert.deepEqual(await convert(input, true), await load("plain"));
});

it("inherits hidden styles, restores nested visibility and leaves following text in place", async () => {
  const hidden = await convert('<text:p>A<text:span text:style-name="Child">HIDDEN<text:span>INHERITED</text:span><text:s text:c="8"/><text:tab/><text:line-break/><text:span text:style-name="Visible">B</text:span>HIDDEN AGAIN</text:span>C<text:span text:style-name="Hidden"/>D</text:p><text:p>After</text:p>');
  const plain = await convert('<text:p>ABCD</text:p><text:p>After</text:p>');
  assert.deepEqual(hidden, plain);
});

it("inherits paragraph visibility while explicit visible spans and the next paragraph remain visible", async () => {
  assert.deepEqual(await convert('<text:p text:style-name="HiddenP">HIDDEN<text:span text:style-name="Visible">Shown</text:span>HIDDEN</text:p><text:p>After</text:p>'), await convert('<text:p>Shown</text:p><text:p>After</text:p>'));
});
