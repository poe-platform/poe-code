import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (pattern: string, dash: string) => `style:text-underline-style="${pattern === "bold" || pattern === "auto" ? dash : pattern === "thick" ? "solid" : pattern}" style:text-underline-type="${pattern === "none" ? "none" : "single"}" style:text-underline-width="${pattern === "bold" || pattern === "thick" ? "bold" : "auto"}"`;
function document(family: string, pattern: string, dash: string) {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>` +
    style("Parent", "paragraph", decoration(pattern, dash)) + style("Child", "paragraph", "", "Parent") +
    style("Solid", "paragraph", decoration("solid", dash));
  const automatic = style("Direct", "paragraph", decoration(pattern, dash)) + style("On", "text", decoration(pattern, dash)) +
    style("Off", "text", decoration("none", dash)) + style("OffP", "paragraph", decoration("none", dash), "Parent") +
    style("Override", "paragraph", decoration(pattern, dash), "Solid") + style("Single", "text", decoration("solid", dash)) + style("Thin", "paragraph", decoration("auto", dash)) + style("Auto", "text", decoration("auto", dash)) + style("Reset", "paragraph", decoration("auto", dash), "Parent") + style("Thick", "paragraph", decoration("thick", dash));
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p>' +
    '<text:p><text:span text:style-name="On">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Off">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="OffP">Abc Def</text:p><text:p text:style-name="Solid">Abc Def</text:p><text:p text:style-name="Override">Abc Def</text:p>' +
    '<text:p text:style-name="Direct"><text:span text:style-name="Single">Abc Def</text:span></text:p>' +
    '<text:p text:style-name="Thin">Abc Def</text:p>' +
    '<text:p>Before <text:span text:style-name="On">Abc Def</text:span> After</text:p>' +
    '<text:p>Before <text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span> After</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Auto">B</text:span>C</text:span></text:p>' +
    '<text:p text:style-name="Reset">ABC</text:p><text:p text:style-name="Thick">ABC</text:p>';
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

// Recorded LibreOffice WASM 2.7.2, 18pt: bold dash patterns scale both stroke and pattern.
// Compare each renderer's own glyphs; split-run advances need not match WASM.
for (const [dash, pattern] of [["dash", [4, 2]], ["long-dash", [8, 2]], ["dot-dash", [4, 2, 1, 2]], ["dot-dot-dash", [4, 2, 1, 2, 1, 2]]] as const)
for (const route of ["command", "sync"] as const)
for (const [family, boldWidth, thinWidth] of [["Arial", 1.9, 1], ["Times New Roman", 2, 1], ["Courier New", 2.5, 1.3]] as const)
it(`preserves bold ${dash} underlines in direct, inherited, span and nested styles (${family}, ${route})`, async () => {
  const actual = await convert(document(family, "bold", dash), route);
  const plain = await convert(document(family, "none", dash), route);
  const thin = await convert(document(family, "auto", dash), route);
  assert.deepEqual(actual.glyphs.slice(0, 70), plain.glyphs.slice(0, 70), "whole-text underline preserves glyph placement");
  assert.deepEqual(actual.glyphs.slice(0, 70), thin.glyphs.slice(0, 70));
  const solid = await convert(document(family, "thick", dash), route);
  assert.deepEqual(actual.glyphs, solid.glyphs, "pattern preserves text, font, size, paint and split-run placement");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Abc Def".repeat(10) + "Before Abc Def AfterBefore ABC After" + "ABC".repeat(3));
  const baselines = [...new Set(actual.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, 15);
  for (const [row, baseline] of baselines.entries()) {
    const glyphs = actual.glyphs.filter(glyph => glyph.baselineY === baseline);
    for (const [index, glyph] of glyphs.entries()) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = actual.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
          && start.y < baseline && start.y > baseline - 9;
      });
      const bold = row < 10 ? [1, 2, 3, 7].includes(row) : row === 10 ? index >= 7 && index < 14 : row === 11 ? index === 7 || index === 9 : row === 12 && index !== 1;
      const solid = [6, 8, 14].includes(row), dash = bold || [9, 12, 13].includes(row);
      assert.equal(strokes.length, Number(solid || dash), `row ${row}, glyph ${index}: ${glyph.unicode}`);
      for (const stroke of strokes) {
        const width = bold || row === 14 ? boldWidth : thinWidth;
        assert.equal(stroke.strokeWidth, width, `row ${row}, glyph ${index}: selected width`);
        assert.deepEqual(stroke.strokeColor, glyph.color);
        assert.deepEqual(stroke.dashArray ?? [], dash ? pattern.map(length => length * width) : [], "dash lengths follow the selected stroke");
      }
    }
  }
});

for (const dash of ["dash", "long-dash", "dot-dash", "dot-dot-dash"] as const)
for (const failure of ["output", "cancel"] as const)
it(`keeps bold ${dash} source and previous PDF on ${failure} failure`, async () => {
  const input = document("Arial", "bold", dash), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel bold dash conversion");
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
