import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (pattern: string) => `style:text-underline-style="${pattern}" style:text-underline-type="${pattern === "none" ? "none" : "single"}" style:text-underline-width="auto"`;
function document(family: string, pattern: string) {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>` +
    style("Parent", "paragraph", decoration(pattern)) + style("Child", "paragraph", "", "Parent") +
    style("Solid", "paragraph", decoration("solid"));
  const automatic = style("Direct", "paragraph", decoration(pattern)) + style("On", "text", decoration(pattern)) +
    style("Off", "text", decoration("none")) + style("OffP", "paragraph", decoration("none"), "Parent") +
    style("Override", "paragraph", decoration(pattern), "Solid") + style("Single", "text", decoration("solid"));
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p>' +
    '<text:p><text:span text:style-name="On">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Off">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="OffP">Abc Def</text:p><text:p text:style-name="Solid">Abc Def</text:p><text:p text:style-name="Override">Abc Def</text:p>' +
    '<text:p text:style-name="Direct"><text:span text:style-name="Single">Abc Def</text:span></text:p>' +
    '<text:p>Before <text:span text:style-name="On">Abc Def</text:span> After</text:p>' +
    '<text:p>Before <text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span> After</text:p>';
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
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 2.7.2 paints dot-dot-dash as [4, 2, 1, 2, 1, 2] stroke-width units.
// Check each renderer against its own plain glyphs, not cross-renderer placement.
for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`preserves dot-dot-dash underlines in direct, inherited, span and nested styles (${family}, ${route})`, async () => {
  const actual = await convert(document(family, "dot-dot-dash"), route);
  const plain = await convert(document(family, "none"), route);
  const dash = await convert(document(family, "dash"), route);
  assert.deepEqual(actual.glyphs.slice(0, 63), plain.glyphs.slice(0, 63), "whole-text underline preserves glyph placement");
  const appearance = (page: typeof actual) => page.glyphs.map(glyph => ({
    text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color,
    matrix: glyph.matrix.map(value => Math.round(value * 1e9) / 1e9),
    advance: Math.round(glyph.advanceWidth * 1e9) / 1e9
  }));
  assert.deepEqual(appearance(actual), appearance(dash), "changing the dash pattern preserves text, font, size, paint and split-run placement");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Abc Def".repeat(9) + "Before Abc Def AfterBefore ABC After");
  assert.equal(plain.paths.length, 2, "solid controls remain marked");
  assert.equal(actual.paths.filter(path => path.dashArray?.length).length, dash.paths.filter(path => path.dashArray?.length).length, "changing the pattern preserves stroke coverage");
  for (const [index, glyph] of actual.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 5;
    });
    const row = Math.floor(index / 7);
    const patterned = index < 63 ? [1, 2, 3, 7].includes(row) : index >= 70 && index < 77 || index === 90 || index === 92;
    const solid = index < 63 && [6, 8].includes(row);
    assert.equal(strokes.length, Number(patterned || solid), `glyph ${index}: ${glyph.unicode}`);
    for (const stroke of strokes) {
      const width = stroke.strokeWidth!;
      assert.deepEqual(stroke.dashArray ?? [], patterned ? [4 * width, 2 * width, width, 2 * width, width, 2 * width] : []);
      assert.ok(width > 0);
      assert.deepEqual(stroke.strokeColor, glyph.color);
    }
  }
});

for (const failure of ["output", "cancel"] as const)
it(`keeps dot-dot-dash source and previous PDF on ${failure} failure`, async () => {
  const input = document("Arial", "dot-dot-dash"), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel dot-dot-dash conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const command = createSofficeCommand({limits: failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
