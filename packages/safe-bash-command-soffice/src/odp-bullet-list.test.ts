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
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) {
  it(`preserves authored bullet families and centers their font bands (${route})`, async () => {
    for (const [face, expected] of [["times", "Times-Roman"], ["arial", "Helvetica"]]) {
      const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-bullet-${face}.odp`, import.meta.url))), route);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "•Alpha•Beta");
      const bullet = glyphs[0]!, body = glyphs[1]!;
      assert.equal(bullet.fontName, expected);
      assert.equal(body.fontName, "Helvetica");
      assert.equal(body.fontSize, 18);
      assert.ok(Math.abs(bullet.matrix[4] - 97.087) < 0.01);
      assert.ok(Math.abs(body.matrix[4] - 115.087) < 0.01);
      // The recorded 18pt controls differ by 0.171pt in baseline between
      // Times and Arial. Center font bands independently of marker size,
      // which has its own regression suite.
      const markerBand = face === "times" ? 0.33740234375 : 0.3466796875;
      const expectedRise = 18 * 0.3466796875 - bullet.fontSize * markerBand;
      assert.ok(Math.abs(bullet.baselineY - body.baselineY - expectedRise) < 0.06, JSON.stringify({face, bullet: bullet.matrix, body: body.matrix, expectedRise}));
    }
  });

  it(`retains the recorded slide bullets and their authored indentation (${route})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odp-bullet-list.odp", import.meta.url))), route);
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "•Alpha•Beta");
    assert.ok(pdf.extractText().includes("Alpha"));
    assert.ok(pdf.extractText().includes("Beta"));
    // Recorded LibreOffice WASM positions: frame origin 79.087pt, label +18pt, text +36pt.
    for (const bullet of glyphs.filter(glyph => glyph.unicode === "•")) assert.ok(Math.abs(bullet.matrix[4] - 97.087) < 0.01);
    for (const start of glyphs.filter(glyph => glyph.unicode === "A" || glyph.unicode === "B")) assert.ok(Math.abs(start.matrix[4] - 115.087) < 0.01);
    assert.ok(glyphs.filter(glyph => glyph.unicode !== "•").every(glyph => glyph.fontSize === 18));
  });

  it(`keeps custom bullets once per item and plain slide paragraphs unindented (${route})`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const ns = 'xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"';
    const frame = (x: number, body: string) => `<draw:frame svg:x="${x}pt" svg:y="72pt" svg:width="240pt" svg:height="300pt"><draw:text-box>${body}</draw:text-box></draw:frame>`;
    const pdf = await convert(createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Bold" style:family="paragraph"><style:text-properties fo:font-size="24pt" fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${frame(72, '<text:p>Before</text:p><text:list text:style-name="L"><text:list-item><text:p text:style-name="Bold">Alpha</text:p><text:p>Continued</text:p></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list><text:p>After</text:p>')}${frame(360, '<text:p>Other</text:p>')}</draw:page></office:presentation></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:styles><text:list-style style:name="L"><text:list-level-style-bullet text:level="1" text:bullet-char="&#x25E6;"><style:list-level-properties text:space-before="18pt" text:min-label-width="18pt"/></text:list-level-style-bullet></text:list-style></office:styles></office:document-styles>`)
    }), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before◦AlphaContinued◦NextAfterOther");
    const starts = ["B", "◦", "A", "C", "◦", "N", "A", "O"];
    const positions = [79.087, 97.087, 115.087, 115.087, 97.087, 115.087, 79.087, 367.087];
    let at = 0;
    for (const [i, char] of starts.entries()) {
      const offset = glyphs.slice(at).findIndex(glyph => glyph.unicode === char);
      assert.ok(offset >= 0, char);
      const glyph = glyphs[at + offset]!;
      assert.ok(Math.abs(glyph.matrix[4] - positions[i]!) < 0.01, char);
      if (i === 2) { assert.equal(glyph.fontSize, 24); assert.equal(glyph.fontName, "Helvetica-Bold"); }
      else if (char !== "◦") assert.equal(glyph.fontSize, 18);
      at += offset + 1;
    }
  });
}
