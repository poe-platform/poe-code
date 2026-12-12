import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(body: string | Uint8Array) {
  const input = typeof body !== "string" ? body : createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-size="14pt" fo:color="#ff0000"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

it("renders the supplied tracked deletion inline without shifting the following paragraph", async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-review-deletion.odt", import.meta.url))));
  const text = glyphs.map(g => g.unicode).join("");
  assert.ok(text.startsWith("Before DELETED MARKERafter."), text);
  const after = text.indexOf("after.");
  assert.equal(glyphs[0]!.baselineY, glyphs[after]!.baselineY);
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[after + 6]!.baselineY - 13.8) < 0.01);
});

it("resolves distinct deletion IDs in anchor order once and omits unanchored definitions", async () => {
  const deletion = (id: string, text: string) => `<text:changed-region text:id="${id}"><text:deletion><office:change-info><text:p>metadata</text:p></office:change-info><text:p>${text}</text:p></text:deletion></text:changed-region>`;
  const glyphs = await convert(`<text:tracked-changes>${deletion("second", "Y")}${deletion("first", "X")}${deletion("unused", "hidden")}</text:tracked-changes><text:p>A<text:change text:change-id="first"/>B<text:change-start text:change-id="second"/><text:change-end text:change-id="second"/>C<text:change text:change-id="first"/></text:p><text:p>D</text:p>`);
  assert.equal(glyphs.map(g => g.unicode).join(""), "AXBYCD");
  assert.ok(glyphs.slice(0, 5).every(g => g.baselineY === glyphs[0]!.baselineY));
  const control = await convert("<text:p>AXBYC</text:p><text:p>D</text:p>");
  assert.deepEqual(glyphs.map(g => [g.matrix[4], g.baselineY]), control.map(g => [g.matrix[4], g.baselineY]));
});

it("keeps deleted run formatting and explicit spaces without changing the following text", async () => {
  const glyphs = await convert('<text:tracked-changes><text:changed-region text:id="x"><text:deletion><text:p><text:span text:style-name="Strong">é<text:s text:c="2"/>X</text:span></text:p></text:deletion></text:changed-region></text:tracked-changes><text:p>A<text:change text:change-id="x"/>B</text:p>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "Aé  XB");
  assert.deepEqual(glyphs.map(g => g.fontSize), [11, 14, 14, 14, 14, 11]);
  assert.equal(glyphs[0]!.baselineY, glyphs.at(-1)!.baselineY);
});
