import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (width: string, pattern = "wave") => `style:text-underline-style="${pattern}" style:text-underline-type="${pattern === "none" ? "none" : "single"}" style:text-underline-width="${width}"`;
function document(family: string, width: string, size = 18, pattern = "wave") {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:color="#3466A3"/></style:default-style>` +
    style("Parent", "paragraph", decoration(width, pattern)) + style("Child", "paragraph", "", "Parent") +
    style("Solid", "paragraph", decoration("auto", "solid"));
  const automatic = style("Direct", "paragraph", decoration(width, pattern)) + style("On", "text", decoration(width, pattern)) + style("Inherited", "text", "", "On") +
    style("Off", "text", decoration("auto", "none")) + style("OffP", "paragraph", decoration("auto", "none"), "Parent") +
    style("Override", "paragraph", decoration(width, pattern), "Solid") + style("Single", "text", decoration("auto", "solid")) +
    style("Thin", "text", decoration("auto", pattern)) + style("ThinP", "paragraph", decoration("auto", pattern), "Parent") + style("Thick", "paragraph", decoration("bold", "solid"));
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p>' +
    '<text:p><text:span text:style-name="Inherited">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Off">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="OffP">Abc Def</text:p><text:p text:style-name="Solid">Abc Def</text:p><text:p text:style-name="Override">Abc Def</text:p>' +
    '<text:p text:style-name="Direct"><text:span text:style-name="Single">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="ThinP">Abc Def</text:p>' +
    '<text:p>Before <text:span text:style-name="On">Abc Def</text:span> After</text:p>' +
    '<text:p>Before <text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span> After</text:p>' +
    '<text:p>Before <text:span text:style-name="On">A<text:span text:style-name="Thin">B</text:span>C</text:span> After</text:p>' +
    '<text:p text:style-name="Direct"><text:span text:style-name="Thin">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="Thick">Abc Def</text:p>';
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

// Recorded LibreOffice WASM 2.7.2: a bold wave has a 0.15pt stroke,
// an automatic wave has a 0.05pt stroke, and both have an empty dash array.
// Wave geometry still follows the font and size; bold survives nested resets.
for (const route of ["command", "sync"] as const)
for (const [family, size, heavy, thin] of [["Arial", 18, 1.9, 1], ["Times New Roman", 18, 2, 1], ["Courier New", 18, 2.5, 1.3], ["Arial", 12, 1.3, 0.6]] as const)
it(`preserves bold wave underline thickness and curves through inheritance and resets (${family}, ${size}pt, ${route})`, async () => {
  const actual = await convert(document(family, "bold", size), route);
  const control = await convert(document(family, "auto", size), route);
  assert.deepEqual(actual.glyphs.slice(0, 70), control.glyphs.slice(0, 70), "whole-text width preserves glyphs, fonts, size, color and placement");
  // Retain the same underline boundaries when comparing split-run placement.
  const equivalent = await convert(document(family, "bold", size, "solid"), route);
  assert.deepEqual(actual.glyphs, equivalent.glyphs);
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Abc Def".repeat(10) + "Before Abc Def AfterBefore ABC AfterBefore ABC After" + "Abc Def".repeat(2));
  const baselines = [...new Set(actual.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, 15);
  for (const [row, baseline] of baselines.entries()) {
    const glyphs = actual.glyphs.filter(glyph => glyph.baselineY === baseline);
    for (const [index, glyph] of glyphs.entries()) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = actual.paths.filter(path => {
        const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic");
        return points.some(point => point.x < middle) && points.some(point => point.x > middle)
          && points.every(point => point.y < baseline && point.y > baseline - 9);
      });
      const bold = row < 10 ? [1, 2, 3, 7].includes(row) : row === 10 ? index >= 7 && index < 14 : [11, 12].includes(row) && (index === 7 || index === 9);
      const solid = [6, 8, 14].includes(row), reset = [9, 13].includes(row) || row === 12 && index === 8;
      // A completed wave can extend slightly into the adjacent unmarked space.
      if (!glyph.unicode.trim() && !bold && !solid && !reset) continue;
      assert.equal(strokes.length, Number(bold || solid || reset), `row ${row}, glyph ${index}: ${glyph.unicode}`);
      for (const stroke of strokes) {
        assert.equal(stroke.strokeWidth, solid ? row === 14 ? heavy : thin : bold ? 0.15 : 0.05, `row ${row}: stroke thickness`);
        assert.equal(stroke.segments.some(segment => segment.kind === "cubic"), !solid, `row ${row}: wave shape`);
        assert.deepEqual(stroke.dashArray ?? [], [], `row ${row}: continuous wave stroke`);
        assert.deepEqual(stroke.strokeColor, glyph.color);
      }
    }
  }
});

for (const failure of ["output", "cancel"] as const)
it(`keeps bold wave source and previous PDF on ${failure} failure`, async () => {
  const input = document("Arial", "bold"), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel bold wave conversion");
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
