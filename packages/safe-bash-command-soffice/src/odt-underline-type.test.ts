import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decorations = {
  none: 'style:text-underline-style="none"',
  single: 'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto"',
  double: 'style:text-underline-style="solid" style:text-underline-type="double" style:text-underline-width="auto"',
  bold: 'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="bold"'
};
function document(family: string, parent: keyof typeof decorations, complete: boolean) {
  let styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" style:text-underline-color="#D02030"/></style:default-style>` +
    style("Parent", "paragraph", decorations[parent]) + style("Outer", "text", decorations[parent]);
  let automatic = "", body = '<text:p text:style-name="Parent">A</text:p>';
  for (const type of ["single", "double", "none"] as const) {
    // Recorded LibreOffice WASM ODT reexports resolve type-only single/double
    // locally to solid single/double, before inheriting the parent's decoration.
    const properties = complete ? decorations[type] : `style:text-underline-type="${type}"`;
    styles += style(type, "paragraph", properties, "Parent") + style(`${type}Span`, "text", properties, "Outer");
    automatic += style(`${type}Direct`, "paragraph", properties) + style(`${type}Child`, "paragraph", "", type) + style(`${type}Nested`, "text", properties);
    body += `<text:p text:style-name="${type}Direct">B</text:p><text:p text:style-name="${type}Child">B</text:p>` +
      `<text:p text:style-name="Parent"><text:span text:style-name="${type}Span">B</text:span></text:p>` +
      `<text:p><text:span text:style-name="Outer">A<text:span text:style-name="${type}Nested">B</text:span>C</text:span></text:p>`;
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
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const parent of ["none", "single", "double", "bold"] as const)
it(`resolves ODT underline types before ${parent} inheritance (${family}, ${route})`, async () => {
  const actual = await convert(document(family, parent, false), route);
  const complete = await convert(document(family, parent, true), route);
  assert.deepEqual(actual.glyphs, complete.glyphs, "type-only declarations preserve text, font, size, color and baselines");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "A" + "BBBABC".repeat(3));
  assert.deepEqual(actual.paths, complete.paths, "type-only declarations match complete local declarations, including nested A/C restoration and underline color");
  for (const [index, glyph] of actual.glyphs.entries()) {
    const type = glyph.unicode === "B" ? ["single", "double", "none"][Math.floor((index - 1) / 6)] : parent;
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 5;
    });
    assert.equal(strokes.length, type === "none" ? 0 : type === "double" ? 2 : 1, `${glyph.unicode}: ${type}`);
  }
});
