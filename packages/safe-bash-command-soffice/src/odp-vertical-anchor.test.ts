import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odp-vertical-anchor/${name}`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

const glyphs = (pdf: PdfDocument) => pdf.getPages()[0]!.evaluateDisplayList().glyphs;
it("matches top, middle and bottom baselines from the LibreOffice WASM reference", async () => {
  for (const alignment of ["top", "middle", "bottom"]) {
    const pdf = await convert(fixture(`${alignment}.odp`));
    assert.deepEqual(pdf.extractPages().map(p => [p.width, p.height]), [[720, 540]]);
    const actual = glyphs(pdf), reference = glyphs(PdfDocument.load(fixture(`${alignment}.pdf`)));
    assert.equal(actual.map(g => g.unicode).join(""), "MARKER");
    assert.ok(Math.abs(actual[0]!.baselineY - reference[0]!.baselineY) < 0.1, `${alignment}: ${actual[0]!.baselineY} vs ${reference[0]!.baselineY}`);
    assert.ok(Math.abs(actual[0]!.matrix[4] - reference[0]!.matrix[4]) < 0.1);
  }
});

const encode = (value: string) => new TextEncoder().encode(value);
function input(alignment: string, height = 144) {
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:fo="fo" xmlns:svg="svg"';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="graphic"><style:graphic-properties draw:textarea-vertical-align="bottom" fo:padding-top="10pt" fo:padding-bottom="20pt" fo:padding-left="6pt" fo:padding-right="6pt"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Frame" style:family="graphic" style:parent-style-name="Base">${alignment ? `<style:graphic-properties draw:textarea-vertical-align="${alignment}"/>` : ""}</style:style><style:style style:name="Text" style:family="paragraph"><style:text-properties fo:font-size="18pt"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:frame draw:style-name="Frame" svg:x="72pt" svg:y="72pt" svg:width="90pt" svg:height="${height}pt"><draw:text-box><text:p text:style-name="Text">Alpha beta gamma<text:line-break/>Delta</text:p><text:p text:style-name="Text">End</text:p></draw:text-box></draw:frame><draw:frame svg:x="300pt" svg:y="72pt" svg:width="90pt" svg:height="144pt"><draw:text-box><text:p>Other</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)
  });
}
it("aligns the whole wrapped, multiline, multiparagraph block with inherited padding and explicit top reset", async () => {
  const top = glyphs(await convert(input("top")));
  const middle = glyphs(await convert(input("middle")));
  const bottom = glyphs(await convert(input("")));
  const count = top.findIndex(g => g.unicode === "O");
  const lines = [...new Set(top.slice(0, count).map(g => g.baselineY))];
  assert.equal(lines.length, 5);
  assert.equal(top[0]!.matrix[4], 78);
  // Five 18pt Liberation Sans line boxes (711 hundredths-mm each) in 114pt of padded height.
  const free = 144 - 10 - 20 - 5 * 711 * 72 / 2540;
  for (let i = 0; i < count; i++) {
    assert.ok(Math.abs(top[i]!.baselineY - middle[i]!.baselineY - free / 2) < 0.001);
    assert.ok(Math.abs(top[i]!.baselineY - bottom[i]!.baselineY - free) < 0.001);
    assert.equal(top[i]!.matrix[4], bottom[i]!.matrix[4]);
    assert.equal(top[i]!.unicode, bottom[i]!.unicode);
  }
  assert.deepEqual(top.slice(count), middle.slice(count));
  assert.deepEqual(top.slice(count), bottom.slice(count));
});
it("keeps overflowing text at the top instead of shifting it above the frame", async () => {
  assert.deepEqual(glyphs(await convert(input("bottom", 50))), glyphs(await convert(input("top", 50))));
});
