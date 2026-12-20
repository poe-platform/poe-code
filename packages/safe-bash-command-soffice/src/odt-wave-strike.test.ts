import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(family: string, kind: "single" | "double" | "bold", lineStyle: "wave" | "solid") {
  const strike = `style:text-line-through-style="${lineStyle}" style:text-line-through-type="${kind === "double" ? "double" : "single"}" style:text-line-through-width="${kind === "bold" ? "bold" : "auto"}"`;
  const sibling = `style:text-line-through-style="solid" style:text-line-through-type="${kind === "double" ? "single" : "double"}" style:text-line-through-width="auto"`;
  const off = 'style:text-line-through-style="none" style:text-line-through-type="none" style:text-line-through-width="auto"';
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>` +
    style("Base", "paragraph", sibling) + style("Named", "paragraph", strike) + style("OffP", "paragraph", off, "Named") +
    style("On", "text", strike) + style("Off", "text", off, "On") + style("Reset", "text", sibling, "On");
  const automatic = style("Direct", "paragraph", strike) + style("Child", "paragraph", "", "Named") +
    style("Override", "paragraph", strike, "Base");
  const body = '<text:p>P</text:p><text:p text:style-name="Direct">A</text:p><text:p text:style-name="Child">C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span></text:p>' +
    '<text:p text:style-name="Override">A</text:p><text:p text:style-name="Base">S</text:p><text:p text:style-name="OffP">B</text:p>' +
    '<text:p text:style-name="Direct">A<text:span text:style-name="Off">B</text:span>C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Reset">S</text:span>C</text:span></text:p>';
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
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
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

// Recorded LibreOffice WASM 2.7.2 renders wave strikes as solid lines;
// ODT reexport canonicalizes the style while retaining single/double/bold.
for (const route of ["command", "sync"] as const)
for (const [family, kind] of [["Arial", "single"], ["Times New Roman", "single"], ["Courier New", "single"], ["Arial", "double"], ["Arial", "bold"]] as const)
it(`renders wave strikethrough as solid (${family}, ${kind}, ${route})`, async () => {
  const actual = await convert(document(family, kind, "wave"), route);
  const target = await convert(document(family, kind, "solid"), route);
  assert.deepEqual(actual, target, "preserve glyphs, layout and solid paths through inheritance, overrides and nested resets");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "PACABCASBABCASC");
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
    });
    const count = glyph.unicode === "A" || glyph.unicode === "C" ? (kind === "double" ? 2 : 1) : glyph.unicode === "S" ? (kind === "double" ? 1 : 2) : 0;
    assert.equal(strokes.length, count, glyph.unicode);
    for (const stroke of strokes) {
      assert.deepEqual(stroke.dashArray ?? [], []);
      assert.equal(stroke.segments.length, 2);
      if (family === "Arial") assert.equal(stroke.strokeWidth, glyph.unicode === "S" ? (kind === "double" ? 1 : 0.6) : kind === "double" ? 0.6 : kind === "bold" ? 1.9 : 1);
    }
  }
});

it("preserves wave-strike input and previous output when the PDF exceeds its limit", async () => {
  const input = document("Arial", "bold", "wave"), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: {maxOutputBytes: 1}}).execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
