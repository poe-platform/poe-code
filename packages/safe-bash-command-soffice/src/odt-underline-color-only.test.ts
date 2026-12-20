import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decorations = [
  'style:text-underline-style="none"',
  'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto"',
  'style:text-underline-style="solid" style:text-underline-type="double" style:text-underline-width="auto"',
  'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="bold"'
];
function document(family: string, properties: string) {
  let styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  let automatic = "", body = "";
  for (const [index, decoration] of decorations.entries()) {
    const base = `Base${index}`, child = `Child${index}`, direct = `Direct${index}`, span = `Span${index}`, outer = `Outer${index}`;
    styles += style(base, "paragraph", decoration) + style(child, "paragraph", properties, base) + style(outer, "text", decoration);
    automatic += style(direct, "paragraph", properties, base) + style(span, "text", properties);
    body += `<text:p text:style-name="${direct}">ABC</text:p><text:p text:style-name="${child}">ABC</text:p>` +
      `<text:p text:style-name="${base}"><text:span text:style-name="${span}">ABC</text:span></text:p>` +
      `<text:p text:style-name="${base}">A<text:span text:style-name="${span}">B</text:span>C</text:p>` +
      `<text:p><text:span text:style-name="${outer}">A<text:span text:style-name="${span}">B</text:span>C</text:span></text:p>`;
  }
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice();
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
      let diagnostic = "";
      const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output);
  return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
}

// Recorded LibreOffice WASM 2.7.2 ODT reexports resolve a local color-only
// declaration to underline-style="none", without changing the inherited paint.
for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`clears inherited underline for color-only direct, named, span and nested styles (${family}, ${route})`, async () => {
  const color = 'style:text-underline-color="#D02030"';
  const actual = await convert(document(family, color), route);
  const expected = await convert(document(family, `${decorations[0]} ${color}`), route);
  assert.equal(actual.flatMap(page => page.glyphs).map(glyph => glyph.unicode).join(""), "ABC".repeat(20));
  assert.ok(expected.flatMap(page => page.paths).length > 0, "parent underline must remain on surrounding A/C");
  assert.deepEqual(actual, expected, "color-only declarations must match explicit none, including A/C restoration and glyph paint");
});

it("keeps presentation color-only inheritance outside Writer declaration resolution", () => {
  const content = encode(`<office:document-content ${namespaces}><office:automatic-styles>${style("Parent", "paragraph", decorations[1]!)}${style("Color", "text", 'style:text-underline-color="#D02030"')}</office:automatic-styles><office:body><office:presentation><draw:page><text:p text:style-name="Parent">A<text:span text:style-name="Color">B</text:span>C</text:p></draw:page></office:presentation></office:body></office:document-content>`);
  const [block] = odtPdfBlocks(content, new Map());
  assert.equal(block?.text, "ABC");
  assert.deepEqual(block?.styles?.map(run => run.underline), [1, 1, 1]);
});
