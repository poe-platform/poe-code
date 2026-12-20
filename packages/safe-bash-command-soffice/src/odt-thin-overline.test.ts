import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(font: string, width: string, family = "overline") {
  const decoration = (value: string, on = true) => `style:text-${family}-style="${on ? "solid" : "none"}" style:text-${family}-type="${on ? "single" : "none"}" style:text-${family}-width="${value}"`;
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${font}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>` +
    style("Named", "paragraph", decoration(width)) + style("Ordinary", "paragraph", decoration("auto")) + style("OffP", "paragraph", decoration("auto", false), "Named") +
    style("On", "text", decoration(width)) + style("Off", "text", decoration("auto", false), "On") + style("Reset", "text", decoration("auto"), "On");
  const automatic = style("Direct", "paragraph", decoration(width)) + style("Child", "paragraph", "", "Named") + style("Override", "paragraph", decoration(width), "Ordinary");
  const body = '<text:p>P</text:p><text:p text:style-name="Direct">A</text:p><text:p text:style-name="Child">C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span></text:p>' +
    '<text:p text:style-name="Override">A</text:p><text:p text:style-name="Ordinary">S</text:p><text:p text:style-name="OffP">B</text:p>' +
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
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  if (route === "sync") {
    const files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
    const result = runSofficeCliSync(args, files);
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
        ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 2.7.2: solid/single overline thin and medium equal auto;
// thick equals bold, while thick strikethrough remains auto.
// Compare glyphs and paths independently within each maintained renderer.
for (const [width, target] of [["thin", "auto"], ["medium", "auto"], ["thick", "bold"]] as const)
for (const route of ["command", "sync"] as const)
for (const font of ["Arial", "Times New Roman", "Courier New"])
it(`treats ${width} overline as ${target} through inheritance and nested resets (${font}, ${route})`, async () => {
  const actual = await convert(document(font, width), route);
  const canonical = await convert(document(font, target), route);
  assert.deepEqual(actual, canonical, `${width} and ${target} must produce identical glyphs and paths`);
  if (target === "bold") assert.notDeepEqual(actual.paths, (await convert(document(font, "auto"), route)).paths, "thick overlines must be heavier than ordinary overlines");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "PACABCASBABCASC");
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const paths = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 25;
    });
    assert.equal(paths.length, "PB".includes(glyph.unicode) ? 0 : 1, `overline coverage above ${glyph.unicode}`);
  }
  for (const family of ["underline", "line-through"])
    assert.deepEqual(await convert(document(font, width, family), route), await convert(document(font, family === "underline" ? target : "auto", family), route), `${width} ${family} retains its canonical width`);
  assert.deepEqual(await convert(document(font, "thick", "line-through"), route), await convert(document(font, "auto", "line-through"), route), "thick strikethrough must retain ordinary width");
});

for (const width of ["thin", "medium", "thick"])
it(`preserves input and previous output when a ${width} overline PDF exceeds its limit`, async () => {
  const input = document("Arial", width), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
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
