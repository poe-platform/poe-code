import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, automatic = "", styles = "", presentation = true) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style>${automatic}</office:automatic-styles><office:body>${presentation ? `<office:presentation><draw:page><draw:frame draw:style-name="Neutral"><draw:text-box>${body}</draw:text-box></draw:frame></draw:page></office:presentation>` : `<office:text>${body}</office:text>`}</office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command", extension = "odp") {
  const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`;
  try {
    await writeFuseFile(fs, path, input);
    const args = ["--headless", "--convert-to", "pdf", path];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file"
      ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, path), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), "input.pdf"].sort());
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) {
  for (const fixture of ["odp-slide-size", "odp-position-explicit18"]) it(`uses 18pt for ${fixture} through ${route}`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odp`, import.meta.url))), route);
    assert.equal(pdf.extractText().trim(), "SLIDE 1 marker");
    assert.deepEqual([...new Set(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.fontSize))], [18]);
  });
}

for (const size of [11, 24]) it(`preserves an explicit ${size}pt presentation paragraph`, async () => {
  const pdf = await convert(document('<text:p text:style-name="Sized">Override</text:p><text:p>Default</text:p>',
    `<style:style style:name="Sized" style:family="paragraph"><style:text-properties fo:font-size="${size}pt"/></style:style>`));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "OverrideDefault");
  assert.deepEqual(glyphs.map(g => g.fontSize), [...Array<number>(8).fill(size), ...Array<number>(7).fill(18)]);
});

it("resolves presentation paragraph defaults and named parent styles before the fallback", async () => {
  const pdf = await convert(document('<text:p text:style-name="Child">A</text:p><text:p>B</text:p><text:p text:style-name="Empty">C</text:p>',
    '<style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/><style:style style:name="Empty" style:family="paragraph"/>',
    '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="11pt"/></style:default-style><style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style>'));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
  assert.deepEqual(glyphs.map(g => g.fontSize), [24, 11, 11]);
});

it("restores the presentation fallback after nested explicit text sizes", async () => {
  const pdf = await convert(document('<text:p>A<text:span text:style-name="Small">B<text:span text:style-name="Large">C</text:span>D</text:span>E</text:p>',
    '<style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="11pt"/></style:style><style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style>'));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDE");
  assert.deepEqual(glyphs.map(g => g.fontSize), [18, 11, 24, 11, 18]);
});

it("measures and paints default presentation text exactly like explicit 18pt text", async () => {
  const text = Array<string>(60).fill("WW").join(" ");
  const plain = await convert(document(`<text:p>${text}</text:p>`));
  const explicit = await convert(document(`<text:p text:style-name="Sized">${text}</text:p>`,
    '<style:style style:name="Sized" style:family="paragraph"><style:text-properties fo:font-size="18pt"/></style:style>'));
  const glyphs = explicit.getPage(0).evaluateDisplayList().glyphs;
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1);
  const actual = plain.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.length, glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(actual[index]!.unicode, glyph.unicode);
    assert.equal(actual[index]!.fontSize, glyph.fontSize);
    assert.deepEqual(actual[index]!.bbox, glyph.bbox);
  }
});

for (const extension of ["odt", "docx"]) it(`keeps ordinary ${extension} text at 11pt`, async () => {
  const input = extension === "odt" ? document("<text:p>Writer</text:p>", "", "", false)
    : createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Writer</w:t></w:r></w:p></w:body></w:document>')});
  const pdf = await convert(input, "command", extension);
  assert.equal(pdf.extractText().trim(), "Writer");
  assert.deepEqual([...new Set(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.fontSize))], [11]);
});
