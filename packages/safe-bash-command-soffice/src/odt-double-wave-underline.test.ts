import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (pattern: string) => `style:text-underline-style="${pattern === "double-wave" ? "wave" : pattern}" style:text-underline-type="${pattern === "none" ? "none" : pattern === "double-wave" ? "double" : "single"}" style:text-underline-width="auto"`;
function document(family: string, pattern: string) {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>` +
    style("Parent", "paragraph", decoration(pattern)) + style("Child", "paragraph", "", "Parent") +
    style("Solid", "paragraph", decoration("solid"));
  const automatic = style("Direct", "paragraph", decoration(pattern)) + style("On", "text", decoration(pattern)) +
    style("Off", "text", decoration("none")) + style("OffP", "paragraph", decoration("none"), "Parent") +
    style("Override", "paragraph", decoration(pattern), "Solid") + style("Single", "text", decoration("solid")) + style("Wave", "paragraph", decoration("wave"));
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p>' +
    '<text:p><text:span text:style-name="On">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Off">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="OffP">Abc Def</text:p><text:p text:style-name="Solid">Abc Def</text:p><text:p text:style-name="Override">Abc Def</text:p>' +
    '<text:p text:style-name="Direct"><text:span text:style-name="Single">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="Wave">Abc Def</text:p>' +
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

// Recorded LibreOffice WASM 2.7.2 paints two separate waves for wave + double.
// Compare each renderer's own glyphs; split-run advances need not match WASM.
for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`preserves double-wave underlines in direct, inherited, span and nested styles (${family}, ${route})`, async () => {
  const actual = await convert(document(family, "double-wave"), route);
  const plain = await convert(document(family, "none"), route);
  const single = await convert(document(family, "wave"), route);
  assert.deepEqual(actual.glyphs.slice(0, 70), plain.glyphs.slice(0, 70), "whole-text underline preserves glyph placement");
  assert.deepEqual(actual.glyphs, single.glyphs, "wave type preserves text, font, size, paint and split-run placement");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Abc Def".repeat(10) + "Before Abc Def AfterBefore ABC After");
  assert.equal(plain.paths.length, 3, "solid and single-wave controls remain marked");
  const baselines = [...new Set(actual.glyphs.map(glyph => glyph.baselineY))];
  for (const [row, baseline] of baselines.entries()) {
    const glyphs = actual.glyphs.filter(glyph => glyph.baselineY === baseline);
    for (const [index, glyph] of glyphs.entries()) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = actual.paths.filter(path => {
        const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic");
        return points.some(point => point.x < middle) && points.some(point => point.x > middle)
          && points.every(point => point.y < baseline && point.y > baseline - 9);
      });
      const doubled = row < 10 ? [1, 2, 3, 7].includes(row) : row === 10 ? index >= 7 && index < 14 : index === 7 || index === 9;
      const solid = [6, 8].includes(row), wave = doubled || row === 9;
      assert.equal(strokes.length, doubled ? 2 : Number(solid || wave), `row ${row}, glyph ${index}: ${glyph.unicode}`);
      for (const stroke of strokes) {
        assert.equal(stroke.segments.some(segment => segment.kind === "cubic"), wave);
        assert.ok(stroke.strokeWidth! > 0);
        assert.deepEqual(stroke.strokeColor, glyph.color);
        assert.deepEqual(stroke.dashArray ?? [], []);
      }
      if (doubled) assert.notDeepEqual(strokes[0]!.segments, strokes[1]!.segments, "waves are separate, not overpainted");
    }
  }
});

for (const failure of ["output", "cancel"] as const)
it(`keeps double-wave source and previous PDF on ${failure} failure`, async () => {
  const input = document("Arial", "double-wave"), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel double-wave conversion");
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
