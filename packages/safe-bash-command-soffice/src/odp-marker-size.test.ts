import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0 output from converter 2.7.2.
// Both label kinds use these sizes; the source body size stays independent.
for (const route of ["command", "file"] as const) {
  for (const kind of ["numbered", "bullet"] as const) {
    for (const [control, bodySize, markerSize] of [["body12", 12, 5.414], ["body24", 24, 10.8], ["relative100", 18, 18], ["relative50", 18, 9.014]] as const) {
      it(`matches the recorded ${kind} marker size for ${control} (${route})`, async () => {
        const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-marker-size/odp-label-${kind}-${control}.odp`, import.meta.url)));
        const glyphs = await convert(input, route);
        assert.equal(glyphs.map(glyph => glyph.unicode).join(""), kind === "bullet" ? "•Alpha•Beta" : "1.Alpha2.Beta");
        const markers = glyphs.filter(glyph => ["•", "1", "2", "."].includes(glyph.unicode));
        for (const marker of markers) assert.ok(Math.abs(marker.fontSize - markerSize) < 0.05, `expected ${markerSize}pt, got ${marker.fontSize}pt`);
        for (const glyph of glyphs.filter(glyph => !markers.includes(glyph))) assert.equal(glyph.fontSize, bodySize);
        for (const marker of markers.filter(glyph => glyph.unicode !== ".")) assert.ok(Math.abs(marker.matrix[4] - 97.087) < 0.01);
        for (const body of glyphs.filter(glyph => glyph.unicode === "A" || glyph.unicode === "B")) assert.ok(Math.abs(body.matrix[4] - 115.087) < 0.01);
      });
    }
  }
}

it("resolves each named nested level against its own first text run", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const ns = 'xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg"';
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:frame svg:x="72pt" svg:y="72pt" svg:width="240pt" svg:height="300pt"><draw:text-box><text:list text:style-name="L"><text:list-item><text:p>Outer</text:p><text:list><text:list-item><text:p><text:span text:style-name="Large">Inner</text:span></text:p></text:list-item></text:list></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="." text:start-value="3"><style:text-properties fo:font-size="50%"/></text:list-level-style-number><text:list-level-style-bullet text:level="2" text:bullet-char="◦"><style:text-properties fo:font-size="100%"/></text:list-level-style-bullet></text:list-style></office:styles></office:document-styles>`)
  });
  const glyphs = await convert(input, "command");
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "3.Outer◦Inner4.Next");
  for (const char of ["3", "4"]) assert.equal(glyphs.find(glyph => glyph.unicode === char)!.fontSize, 9);
  assert.equal(glyphs.find(glyph => glyph.unicode === "◦")!.fontSize, 24);
  assert.equal(glyphs.find(glyph => glyph.unicode === "I")!.fontSize, 24);
  for (const char of ["O", "N"]) assert.equal(glyphs.find(glyph => glyph.unicode === char)!.fontSize, 18);
});

for (const face of ["arial", "times", "default", "diamond"]) {
  it(`keeps the fractional-percentage equal-size ${face} control at 11pt`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-marker-size/odp-bullet-equal11-${face}.odp`, import.meta.url)));
    const glyphs = await convert(input, "command");
    const marker = face === "diamond" ? "◆" : "•";
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `${marker}Alpha${marker}Beta`);
    for (const glyph of glyphs) assert.ok(Math.abs(glyph.fontSize - (glyph.unicode === marker ? 11 : 18)) < 0.01);
    if (face === "arial" || face === "times") assert.equal(glyphs[0]!.fontName, face === "arial" ? "Helvetica" : "Times-Roman");
    for (const glyph of glyphs.filter(glyph => glyph.unicode !== marker)) assert.equal(glyph.fontName, "Helvetica");
  });
}
