import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(family: string, type: "none" | "single" | "double", lineStyle: "none" | "solid", width: "auto" | "bold") {
  const attributes = [`style:text-overline-style="${lineStyle}"`, `style:text-overline-type="${type}"`, `style:text-overline-width="${width}"`];
  const overline = attributes.join(" ");
  const solid = `style:text-overline-style="solid" style:text-overline-type="${type === "double" ? "double" : "single"}" style:text-overline-width="auto"`;
  const off = 'style:text-overline-style="none" style:text-overline-type="none" style:text-overline-width="auto"';
  const styleOff = 'style:text-overline-style="none"';
  const partial = 'style:text-overline-type="none"';
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>` +
    style("Base", "paragraph", solid) + style("Named", "paragraph", overline) +
    style("StyleOff", "paragraph", styleOff, "Named") + style("OffP", "paragraph", off, "Named") + style("PartialP", "paragraph", partial, "Named") +
    style("On", "text", overline) + style("Off", "text", off, "On") + style("Partial", "text", partial, "On");
  let automatic = style("Direct", "paragraph", overline) + style("Child", "paragraph", "", "Named") +
    style("Override", "paragraph", overline, "Base") + style("Reset", "paragraph", "", "Base");
  let body = '<text:p>P</text:p><text:p text:style-name="Direct">A</text:p><text:p text:style-name="Child">C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span></text:p>' +
    '<text:p text:style-name="Override">A</text:p><text:p text:style-name="Reset">C</text:p>' +
    '<text:p text:style-name="StyleOff">B</text:p><text:p text:style-name="OffP">B</text:p><text:p text:style-name="PartialP">B</text:p>' +
    '<text:p text:style-name="Direct">A<text:span text:style-name="Partial">B</text:span>C</text:p>';
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const name = `Order${order.join("")}`;
    automatic += style(name, "paragraph", order.map(index => attributes[index]).join(" "));
    body += `<text:p text:style-name="${name}">A</text:p>`;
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

for (const route of ["command", "sync"] as const)
for (const [family, boldWidth] of [["Arial", 1.9], ["Times New Roman", 2], ["Courier New", 2.5]] as const)
for (const [lineStyle, type, width] of [["none", "single", "auto"], ["none", "double", "auto"], ["solid", "none", "auto"], ["none", "none", "bold"]] as const)
it(`merges local overline style and type before inheritance (${lineStyle}/${type}/${width}, ${family}, ${route})`, async () => {
  // Recorded LibreOffice WASM 2.7.2: positive local style/type with auto width,
  // or bold width with both style/type none, survives before inheritance.
  const actual = await convert(document(family, type, lineStyle, width), route);
  const target = await convert(document(family, type === "double" ? "double" : "single", "solid", width), route);
  assert.deepEqual(actual.glyphs, target.glyphs, "preserve text, font, size, color and baselines");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "PACABCACBBBABCAAAAAA");
  assert.deepEqual(actual.paths, target.paths, "match positive overline, including complete and partial resets and all attribute orders");
  for (const [index, glyph] of actual.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize;
    });
    assert.equal(strokes.length, glyph.unicode === "A" || glyph.unicode === "C" ? (type === "double" ? 2 : 1) : 0, glyph.unicode);
    if (width === "bold" && strokes.length && index !== 7) {
      assert.equal(strokes[0]!.strokeWidth, boldWidth, "select the recorded bold width");
      assert.deepEqual(strokes[0]!.strokeColor, glyph.color);
      assert.deepEqual(strokes[0]!.dashArray ?? [], []);
    }
  }
});

for (const [lineStyle, type, width] of [["none", "double", "auto"], ["solid", "none", "auto"], ["none", "none", "bold"]] as const)
it(`preserves ${lineStyle}/${type}/${width} input and previous output when the PDF exceeds its limit`, async () => {
  const input = document("Arial", type, lineStyle, width), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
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
