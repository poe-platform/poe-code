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
    style("Named", "paragraph", position) + style("On", "text", position) + style("Normal", "text", "0% 100%", "On");
  const automatic = style("Direct", "paragraph", position) + style("Child", "paragraph", "", "Named") + style("Off", "paragraph", "0% 100%", "Named");
  const body = '<text:p text:style-name="Direct">ABC</text:p><text:p text:style-name="Child">ABC</text:p>' +
    '<text:p>A<text:span text:style-name="On">B</text:span>C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Normal">B</text:span>C</text:span></text:p>' +
    '<text:p text:style-name="Off">ABC</text:p>';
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
// 70.4% becomes 70%; 70.5% and 70.6% become 71%, also for super/sub.
// Compare fractional and integer controls within the retained renderer.
for (const [position, target, size] of [
  ["0% 70.4%", "0% 70%", 12.6], ["0% 70.5%", "0% 71%", 12.8],
  ["0% 70.6%", "0% 71%", 12.8], ["super 70.5%", "super 71%", 12.8], ["sub 70.5%", "sub 71%", 12.8]
] as const) test(`ODT rounds text-position scale before layout: ${position}`, async () => {
  const actual = await convert(document(position)), expected = await convert(document(target));
  const glyphs = actual.display.glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC".repeat(5));
  assert.deepEqual(glyphs.map(glyph => glyph.fontSize), [size, size, size, size, size, size, 18, size, 18, size, 18, size, 18, 18, 18]);
  assert.deepEqual(actual, expected, "import normalization must preserve glyphs, advances, line positions and page bounds");
  assert.equal(glyphs[9]!.baselineY, glyphs[11]!.baselineY, "position resumes after the nested reset");
  assert.equal(glyphs[6]!.baselineY, glyphs[8]!.baselineY, "position does not leak out of the span");
  if (position.startsWith("0%")) assert.equal(glyphs[9]!.baselineY, glyphs[10]!.baselineY, "zero offset only scales glyphs");
  else assert.equal(Math.sign(glyphs[9]!.baselineY - glyphs[10]!.baselineY), position.startsWith("super") ? 1 : -1);
});

test("ODT file SDK uses the same rounded scale import", async () => {
  const actual = await convert(document("0% 70.5%"), "file");
  assert.equal(actual.display.glyphs[0]!.fontSize, 12.8);
  assert.deepEqual(actual, await convert(document("0% 71%")));
});
