import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(font: string, size: number, scale: number, mode: string, offset = 0) {
  const position = `${offset}% ${scale}%`;
  const paragraph = ["paragraph", "reset", "inherited"].includes(mode)
    ? `<style:text-properties style:text-position="${position}"/>`
    : mode === "explicit" ? `<style:text-properties fo:font-size="${size * scale / 100}pt"/>` : "";
  const body = mode === "mixed" || mode === "reset"
    ? `A<text:span text:style-name="${mode === "mixed" ? "Small" : "Normal"}">B</text:span>C<text:line-break/>D<text:span text:style-name="${mode === "mixed" ? "Small" : "Normal"}">E</text:span>F`
    : mode === "allspan" ? '<text:span text:style-name="Small">ABC<text:line-break/>DEF</text:span>' : "ABC<text:line-break/>DEF";
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="P" style:family="paragraph" style:parent-style-name="${mode === "inherited" ? "Parent" : "Base"}" style:master-page-name="Standard"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/>${paragraph}</style:style>
      <style:style style:name="Next" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/></style:style>
      <style:style style:name="Small" style:family="text"><style:text-properties style:text-position="${position}"/></style:style>
      <style:style style:name="Normal" style:family="text"><style:text-properties style:text-position="0% 100%"/></style:style>
      </office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p><text:p text:style-name="Next">Next</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>
      <style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${font}" fo:font-size="${size}pt"/></style:style>
      <style:style style:name="Parent" style:family="paragraph" style:parent-style-name="Base"><style:text-properties style:text-position="-25% 80%"/></style:style>
      </office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612);
    assert.equal(page.height, 792);
    return page.evaluateDisplayList().glyphs.map(glyph => ({text: glyph.unicode, size: glyph.fontSize, y: page.height - glyph.baselineY}));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, LibreOffice core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Baselines are points from page top.
// Zero-offset full lines also match explicit-size controls in 72/144/288dpi pixels.
const cases: {font: string; size: number; scale: number; mode: string; offset: number; baselines: number[]}[] =
  JSON.parse(await readFile(new URL("./fixtures/odt-zero-line-metrics.json", import.meta.url), "utf8"));
for (const {font, size, scale, mode, offset, baselines} of cases) {
  test(`ODT natural line metrics: ${font} ${size}pt ${offset}% ${scale}% ${mode}`, async () => {
    const actual = await convert(document(font, size, scale, mode, offset));
    assert.equal(actual.map(glyph => glyph.text).join(""), "ABCDEFNext");
    for (const [index, glyph] of actual.entries()) {
      assert.ok(Math.abs(glyph.y - baselines[index]!) < 0.11, `glyph ${index}: baseline ${glyph.y} != ${baselines[index]}`);
      const small = index < 6 && (mode === "mixed" ? index % 3 === 1 : mode === "reset" ? index % 3 !== 1 : true);
      assert.equal(glyph.size, small ? size * scale / 100 : size);
    }
    if (!offset && ["paragraph", "allspan", "inherited"].includes(mode)) {
      assert.deepEqual(actual, await convert(document(font, size, scale, "explicit")), "zero offset uses the actual font's line metrics");
    }
  });
}

for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT scaled lines preserve source and output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    const input = document("Arial", 18, 50, "paragraph"), previous = encode("previous PDF");
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel scaled-line conversion");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
