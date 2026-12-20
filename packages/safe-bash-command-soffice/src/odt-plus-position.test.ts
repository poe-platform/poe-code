import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(position: string) {
  const style = (name: string, family: string, value: string, parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties${value ? ` style:text-position="${value}"` : ""}/></style:style>`;
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:default-style>' +
    style("Named", "paragraph", "-25% 80%") + style("On", "text", position) + style("Normal", "text", "0% 100%", "On");
  const automatic = style("Direct", "paragraph", position) + style("Child", "paragraph", position, "Named");
  const body = '<text:p text:style-name="Direct">ABC</text:p><text:p text:style-name="Child">ABC</text:p>' +
    '<text:p>A<text:span text:style-name="On">B</text:span>C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Normal">B</text:span>C</text:span></text:p>';
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    return {width: page.width, height: page.height, display: page.evaluateDisplayList()};
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDF and ODT reexports:
// +25% 70% normalizes to 0% 70% in all four placements. When both tokens
// have a leading plus, neither imports and the parent/default is retained.
test("ODT rejects a plus-prefixed offset while importing the independent scale", async () => {
  const actual = await convert(document("+25% 70%"));
  assert.deepEqual(actual, await convert(document("0% 70%")));
  const glyphs = actual.display.glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC".repeat(4));
  assert.deepEqual(glyphs.map(glyph => glyph.fontSize), [12.6, 12.6, 12.6, 12.6, 12.6, 12.6, 18, 12.6, 18, 12.6, 18, 12.6]);
  assert.equal(glyphs[6]!.baselineY, glyphs[7]!.baselineY, "inline plus offset stays on the baseline");
  assert.equal(glyphs[7]!.baselineY, glyphs[8]!.baselineY, "span does not change following text");
  assert.equal(glyphs[9]!.baselineY, glyphs[10]!.baselineY, "nested reset stays on the baseline");
  assert.equal(glyphs[10]!.baselineY, glyphs[11]!.baselineY, "outer position resumes after reset");
});

test("ODT retains inherited position when both percentage tokens have a leading plus", async () => {
  const actual = await convert(document("+25% +70%"));
  assert.deepEqual(actual, await convert(document("")));
  assert.deepEqual(actual.display.glyphs.map(glyph => glyph.fontSize), [18, 18, 18, 14.4, 14.4, 14.4, 18, 18, 18, 18, 18, 18]);
});

test("ODT file SDK rejects the plus offset and preserves the independent scale", async () => {
  assert.deepEqual(await convert(document("+25% 70%"), "file"), await convert(document("0% 70%")));
});
